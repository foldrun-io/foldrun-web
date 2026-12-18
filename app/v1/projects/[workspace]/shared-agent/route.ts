import { versionedJson } from "@/server/api-version";
// The project's shared coding agent (FOL-550): GET reads it (every member —
// the same history for all), POST takes a turn (an editor, one at a time;
// the project's account pays, the starter recorded). A turn sent while
// another runs waits (FOL-690: 202 `queued`) and starts when the turns
// before it end. A person only: signed in, or their own `foldrun login`; a
// key made by hand has no author.

import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ApiError, errorResponse, refuseWith, requirePerson } from "@/server/api";
import { readRun, workspaceDir } from "@/lib/store";
import { records } from "@/lib/records";
import { SHARED_NEEDS_RECORDS, SharedStartDeferred } from "@/platform/queue";
import { newRunId } from "@/lib/runner";
import { requestIdProblem } from "@/platform/run-lookup";
import { markSharedSeen, readSharedAgent, reserveSharedTurn, sharedPromptProblem, startSharedRun } from "@/platform/shared-agent";
import { currentShared, finishShared, projectOf, sharedRefusal, SHARED_AGENT_NAME } from "@/server/shared-agent";
import { idempotent, REPLAY_FRESH_HEADER } from "@/server/idempotency";
import { agentHooks } from "@/lib/start-hooks";
import { callerOf, checkStart, doorOf } from "@/server/start-hooks";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requirePerson(req, "project:read", { cliLogin: true });
    tenant = who.tenant;
    projectOf(workspace, tenant);
    const limit = Number(new URL(req.url).searchParams.get("limit") ?? "") || undefined;
    return versionedJson(req, { ok: true, workspace, ...(await currentShared(tenant, workspace, who.actor.id, limit)) });
  } catch (err) {
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}

/** Is there a run record under this id? (A turn failed before its run was made has none.) */
async function runMade(tenant: string, workspace: string, runId: string | null): Promise<boolean> {
  return runId ? readRun(tenant, workspace, runId) !== null : false;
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
    } else {
      // No request id in the body: the Idempotency-Key stands for one (per person), so a retry finds the turn under
      // the lock and answers it as it is now — a waiting turn's answer is never replayed from the cache (Codex r1).
      const key = req.headers.get("idempotency-key")?.trim();
      if (key) request = `idem-${crypto.createHash("sha256").update(`${tenant}\n${who.actor.id}\n${key}`).digest("hex").slice(0, 40)}`;
    }
    // A turn's run is written in the database with its job, in one transaction (platform enqueueSharedRun): without the
    // project's runs there, refused before anything is reserved.
    if (records(tenant, workspace) === null) throw new ApiError(SHARED_NEEDS_RECORDS, 409);
    if (process.env.FOLDRUN_RUN_ISOLATION !== "k8s") throw new ApiError("this install runs steps without the sandbox the shared agent needs (FOLDRUN_RUN_ISOLATION=k8s) — nothing was started", 409);
    if (!fs.existsSync(path.join(workspaceDir(tenant, workspace), "agents", SHARED_AGENT_NAME, "agent.md"))) {
      throw new ApiError(`the project has no ${SHARED_AGENT_NAME} agent yet — run \`foldrun code\` in it once (or \`foldrun sessions shared\`), which adds it`, 409);
    }
    // The run.before hooks (on: run.before, FOL-788) are asked before the turn is reserved, so a refusal leaves no turn, no run
    // and nothing waiting: a turn that waits was allowed when it was sent, as a queued run is. The door is this
    // request's (rest, or the MCP tool's or run socket's own call).
    await checkStart({ tenant, workspace, door: doorOf(req), target: { kind: "agent", name: SHARED_AGENT_NAME }, targetHooks: agentHooks(tenant, workspace, SHARED_AGENT_NAME), caller: callerOf(tenant, who.actor), task: prompt });
    // What has ended is finished first, so a turn that just ended frees the agent and moves the code.
    await finishShared(tenant, workspace);
    const runId = newRunId();
    const taken = await reserveSharedTurn(tenant, workspace, { author: who.actor.id, prompt, runId, ...(request ? { request } : {}) });
    // Whoever sends a turn has joined the shared session (FOL-688): the first one tells every member, once. Best
    // effort: a turn is never refused because its join could not be written.
    if (!taken.replay) await markSharedSeen(tenant, workspace, who.actor.id, { join: true, stillThere: () => fs.existsSync(workspaceDir(tenant, workspace)) }).catch(() => {});
    if (taken.queued) {
      // It waits: no run yet. Whoever finishes the running turn starts it (platform startNextShared).
      const res = NextResponse.json(
        { ok: true, ...(taken.replay ? { replayed: true } : {}), turn: taken.turn.id, queued: true, position: taken.position, runId: null, revision: taken.revision },
        { status: 202 },
      );
      // True only now: once it starts, a retry must say so. The Idempotency-Key keeps this request's fingerprint
      // (another body under it is 422) and answers a retry through the handler again; the request id (the body's, or
      // the one made from the key above) finds the same turn and says what it is now (Codex r1, r2).
      res.headers.set(REPLAY_FRESH_HEADER, "1");
      return res;
    }
    if (taken.replay) {
      // A start that never ran (failed or taken back before its run): said as it is, as its first answer said it.
      if ((taken.turn.status === "failed" || taken.turn.status === "stopped") && !(await runMade(tenant, workspace, taken.turn.runId))) {
        return refuseWith(taken.turn.note ?? "the turn did not start", 409, { code: "not_started", replayed: true, turn: taken.turn.id, status: taken.turn.status });
      }
      return NextResponse.json({ ok: true, replayed: true, turn: taken.turn.id, queued: false, status: taken.turn.status, runId: taken.turn.runId, revision: taken.turn.baseRevision });
    }
    // The one way a turn's run is made, the same as a turn started from the queue (platform startSharedRun).
    const started = await startSharedRun(
      tenant,
      workspace,
      { turn: taken.turn.id, runId, author: who.actor.id, authorName: who.actor.name ?? "", prompt, snapshot: taken.snapshot, revision: taken.revision },
      { rethrow: true },
    ).catch(async (err) => {
      // Refused for now by the account's or project's admission (a full waiting room, runs paused, an empty wallet):
      // the turn waits, first in line, and starts when a later finisher finds room (review r3: room wait, no fail).
      if (err instanceof SharedStartDeferred) return { ok: false as const, code: "deferred" as const, message: err.message };
      // Turns sent meanwhile wait behind a start that failed: the next goes now.
      await finishShared(tenant, workspace).catch(() => {});
      throw err;
    });
    if (!started.ok && started.code === "deferred") {
      const now = await readSharedAgent(tenant, workspace, 1);
      const position = now.waiting.findIndex((w) => w.id === taken.turn.id) + 1 || null;
      const res = NextResponse.json({ ok: true, turn: taken.turn.id, queued: true, position, runId: null, revision: taken.revision, held: started.message }, { status: 202 });
      res.headers.set(REPLAY_FRESH_HEADER, "1");
      return res;
    }
    if (!started.ok) {
      await finishShared(tenant, workspace).catch(() => {});
      return refuseWith(started.message, 409, { code: started.code });
    }
    return NextResponse.json({ ok: true, turn: taken.turn.id, queued: false, runId, revision: taken.revision }, { status: 202 });
  } catch (err) {
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts; the body's `request` id is the second guard. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
