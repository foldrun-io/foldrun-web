// The project's shared coding agent (FOL-550): GET reads it (every member —
// the same history for all), POST takes a turn (an editor, one at a time;
// the project's account pays, the starter recorded). A person only: signed
// in, or their own `foldrun login`; a key made by hand has no author.

import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { ApiError, errorResponse, refuseWith, requirePerson } from "@/server/api";
import { workspaceDir } from "@/lib/store";
import { newRunId } from "@/lib/runner";
import { sharedRunContext } from "@/lib/conversation";
import { packSnapshot } from "@/lib/snapshot-archive";
import { requestIdProblem } from "@/platform/run-lookup";
import { enqueueFlowRun } from "@/platform/queue";
import { getSnapshot, saveSnapshot } from "@/platform/snapshots";
import { holdSharedCode, releaseSharedTurn, reserveSharedTurn, sharedPromptProblem } from "@/platform/shared-agent";
import { currentShared, finishShared, projectOf, sharedRefusal, SHARED_AGENT_NAME } from "@/server/shared-agent";
import { idempotent } from "@/server/idempotency";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requirePerson(req, "workspace:read", { cliLogin: true });
    tenant = who.tenant;
    projectOf(workspace, tenant);
    const limit = Number(new URL(req.url).searchParams.get("limit") ?? "") || undefined;
    return NextResponse.json({ ok: true, workspace, ...(await currentShared(tenant, workspace, who.actor.id, limit)) });
  } catch (err) {
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requirePerson(req, "run:start", { cliLogin: true });
    tenant = who.tenant;
    projectOf(workspace, tenant);
    let body: Record<string, unknown> = {};
    try {
      const raw = await req.text();
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      throw new ApiError("the body is not JSON — nothing was started", 400);
    }
    const problem = sharedPromptProblem(body.prompt);
    if (problem) throw new ApiError(problem, 400);
    const prompt = String(body.prompt);
    let request: string | undefined;
    if (body.request !== undefined && body.request !== null) {
      const p = requestIdProblem(body.request);
      if (p) throw new ApiError(p, 400);
      request = body.request as string;
    }
    if (process.env.FOLDRUN_RUN_ISOLATION !== "k8s") throw new ApiError("this install runs steps without the sandbox the shared agent needs (FOLDRUN_RUN_ISOLATION=k8s) — nothing was started", 409);
    if (!fs.existsSync(path.join(workspaceDir(tenant, workspace), "agents", SHARED_AGENT_NAME, "agent.md"))) {
      throw new ApiError(`the project has no ${SHARED_AGENT_NAME} agent yet — run \`foldrun code\` in it once (or \`foldrun sessions shared\`), which adds it`, 409);
    }
    // What has ended is finished first, so a turn that just ended frees the agent and moves the code.
    await finishShared(tenant, workspace);
    const runId = newRunId();
    const taken = await reserveSharedTurn(tenant, workspace, { author: who.actor.id, prompt, runId, ...(request ? { request } : {}) });
    if (taken.replay) {
      return NextResponse.json({ ok: true, replayed: true, turn: taken.turn.id, runId: taken.turn.runId, revision: taken.turn.baseRevision });
    }
    try {
      // The code it works on: the shared revision, or an empty folder before any was published.
      let snapshot = taken.snapshot;
      if (!snapshot) snapshot = (await saveSnapshot(tenant, workspace, packSnapshot([]).archive)).snapshotId;
      else if (!(await getSnapshot(tenant, workspace, snapshot))) {
        await releaseSharedTurn(tenant, workspace, taken.turn.id, runId, "the shared code is no longer kept");
        return refuseWith(`the shared code of revision ${taken.revision} is no longer kept — publish it again (\`foldrun sessions shared publish\`)`, 409, { code: "code_gone" });
      }
      // Held again at every turn: a hold that failed when the code moved is made good here (holdSharedCode).
      else await holdSharedCode(tenant, workspace, snapshot);
      const name = [who.actor.name].filter(Boolean)[0] ?? "an editor";
      const instruction =
        `(A turn of this project's shared coding agent, sent by ${name}. Several editors take turns here: earlier turns may be other people's. ` +
        `The shared code is in snapshot/ — what you leave there becomes the project's next shared revision.)\n\n${prompt}`;
      await enqueueFlowRun(
        tenant,
        workspace,
        [{ agent: SHARED_AGENT_NAME, instruction, group: 1, optional: false }],
        `adhoc:${SHARED_AGENT_NAME}`,
        undefined,
        ["shared-agent"],
        who.actor.name,
        { id: runId, snapshot, conversation: { context: sharedRunContext(workspace), input: { text: prompt } }, payer: who.actor.id },
      );
    } catch (err) {
      await releaseSharedTurn(tenant, workspace, taken.turn.id, runId, err instanceof Error ? err.message : "the run could not be started").catch(() => {});
      throw err;
    }
    return NextResponse.json({ ok: true, turn: taken.turn.id, runId, revision: taken.revision }, { status: 202 });
  } catch (err) {
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts; the body's `request` id is the second guard. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
