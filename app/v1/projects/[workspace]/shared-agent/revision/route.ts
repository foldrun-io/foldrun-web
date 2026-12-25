// The shared agent's code (FOL-550). GET downloads the current revision as a
// snapshot archive (every member); POST publishes a revision from a person's
// own copy — an editor, only on the revision they started from, never while
// a turn runs (a local result based on revision A is refused once a turn has
// made revision B: get B and try again).

import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, refuseWith, requirePerson } from "@/server/api";
import { getSnapshot, snapshotArchive, SnapshotRefused } from "@/platform/snapshots";
import { publishSharedRevision } from "@/platform/shared-agent";
import { currentShared, finishShared, projectOf, sharedRefusal } from "@/server/shared-agent";
import { idempotent } from "@/server/idempotency";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requirePerson(req, "project:read", { cliLogin: true });
    tenant = who.tenant;
    projectOf(workspace, tenant);
    const state = await currentShared(tenant, workspace, who.actor.id, 1);
    if (!state.snapshot) return refuseWith("the shared agent has no code yet — take a turn, or publish a folder (`foldrun sessions shared publish`)", 404, { code: "no_code", revision: state.revision });
    const archive = await snapshotArchive(tenant, workspace, state.snapshot);
    return new NextResponse(new Uint8Array(archive), {
      status: 200,
      headers: {
        "content-type": "application/gzip",
        "content-length": String(archive.length),
        "content-disposition": `attachment; filename="${workspace}-shared-r${state.revision}.tar.gz"`,
        "x-foldrun-revision": String(state.revision),
        "x-foldrun-snapshot": state.snapshot,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof SnapshotRefused) return refuseWith(err.message, 410, { code: "code_gone" });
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
      throw new ApiError("the body is not JSON — nothing was published", 400);
    }
    if (typeof body.snapshot !== "string" || !/^[0-9a-f]{64}$/.test(body.snapshot)) throw new ApiError("snapshot: the id POST …/snapshots answered (64 hex characters)", 400);
    if (!Number.isInteger(body.base) || (body.base as number) < 0) throw new ApiError("base: the revision your copy started from (GET …/shared-agent answers `revision`)", 400);
    if (body.note !== undefined && body.note !== null && typeof body.note !== "string") throw new ApiError("note: a line saying what changed", 400);
    if (!(await getSnapshot(tenant, workspace, body.snapshot))) throw new ApiError(`no snapshot ${body.snapshot.slice(0, 12)}… in ${workspace} — send the folder first (POST …/snapshots)`, 404);
    await finishShared(tenant, workspace);
    const out = await publishSharedRevision(tenant, workspace, { author: who.actor.id, snapshot: body.snapshot, base: body.base as number, ...(typeof body.note === "string" && body.note.trim() ? { note: body.note.trim() } : {}) });
    return NextResponse.json({ ok: true, revision: out.revision, published: Boolean(out.turn), ...(out.turn ? { turn: out.turn.id } : {}) }, { status: out.turn ? 201 : 200 });
  } catch (err) {
    if (err instanceof SnapshotRefused) return errorResponse(new ApiError(err.message, 404));
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
