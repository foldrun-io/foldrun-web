import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse, refuse } from "@/server/api";
import { audit } from "@/server/audit";
import { doorPermit, idempotent } from "@/server/idempotency";
import type { Permit } from "@/platform/admission";
import { requireWorkspace } from "@/lib/storage";
import { workspaceDir } from "@/lib/store";
import { deleteSnapshots, listSnapshots, saveSnapshot, SnapshotRefused, SNAPSHOT_LIMITS, type KeptReason } from "@/platform/snapshots";

// Send a folder for an agent on foldrun to work on (Part B3, coding API).
//
//   POST …/snapshots   body: the folder as a .tar.gz (core snapshot-archive.ts —
//                      what `foldrun snapshot push` makes); Content-Length required
//   → 201 { snapshotId, files, bytes, compressedBytes, expiresAt, reused }
//     (200 when this workspace already had this exact folder)
//
// The archive is checked on the server whatever the client did: plain files
// and folders only, no path out, limits while it unpacks, and no secret
// (422, naming the file and line — never the value). Stored once by its hash,
// usable only in this workspace, gone 7 days after it was last sent unless a
// run uses it. platform snapshots.ts.
//
//   GET    …/snapshots?limit=            what this project holds, and how full the organization is
//   DELETE …/snapshots?id= | ?before=    one, or those last sent before a moment
//
// A run that has not ended keeps its snapshot (409), and so does the shared
// session. One an ended run used goes: the run stays, but cannot be run again
// on that folder.

const MAX_BODY = SNAPSHOT_LIMITS.maxCompressedBytes;
const tooBig = () => refuse(`the archive is larger than ${MAX_BODY / 1024 / 1024} MB compressed — leave out build output and dependencies`, 413);

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let permit: Permit | undefined;
  try {
    const { workspace } = await ctx.params;
    // Refuse before reading the body.
    const { tenant, actor } = await requirePermission(req, "snapshot:write");
    if (!fs.existsSync(workspaceDir(tenant, workspace))) return refuse(`project ${workspace} not found`, 404);
    // An upload: a permit at the door before a byte is read (FOL-477).
    permit = await doorPermit(req, "upload", tenant);
    const bytes = Buffer.from(await req.arrayBuffer());
    if (bytes.length > MAX_BODY) return tooBig();
    if (bytes.length === 0) return refuse("send the folder as a .tar.gz request body", 400);

    const saved = await saveSnapshot(tenant, workspace, bytes);
    await audit("snapshot.saved", {
      actor: actor.name,
      tenant,
      subject: workspace,
      detail: { workspace, snapshot: saved.snapshotId, files: saved.files, bytes: saved.bytes, reused: saved.reused },
    });
    return NextResponse.json(saved, { status: saved.reused ? 200 : 201 });
  } catch (err) {
    if (err instanceof SnapshotRefused) return refuse(`the snapshot was refused: ${err.message}`, 422);
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key. The size is checked from the header
 *  first: idempotent() reads the whole body to key it. */
export async function POST(...args: Parameters<typeof postOnce>) {
  const declared = args[0].headers.get("content-length");
  if (declared === null) return refuse("send the archive with a Content-Length", 411);
  if (Number(declared) > MAX_BODY) return tooBig();
  return idempotent(args[0], () => postOnce(...args), { door: { at: "upload", needs: "snapshot:write" } });
}

const LIST_MAX = 500;

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant } = await requirePermission(req, "project:read");
    requireWorkspace(tenant, workspace);
    const asked = new URL(req.url).searchParams.get("limit");
    const limit = asked === null ? 100 : Number(asked);
    if (asked === "" || !Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) return refuse(`limit is a whole number from 1 to ${LIST_MAX}`, 400);
    const { snapshots, total, organization } = await listSnapshots(tenant, workspace, { limit });
    return NextResponse.json({
      ok: true,
      snapshots: snapshots.map((s) => ({
        snapshotId: s.sha256,
        files: s.files,
        bytes: s.bytes,
        compressedBytes: s.compressedBytes,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        runIds: s.runIds,
        current: s.current,
      })),
      total,
      organization,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

const KEPT: Record<KeptReason, { says: string; status: number }> = {
  in_use: { says: "a run that has not ended works on it — stop the run, or wait for it", status: 409 },
  shared_current: { says: "it is the shared session's code, or may be what its running turn just left", status: 409 },
  moving: { says: "a project of this organization is being moved — try again when that is done", status: 409 },
  delete_failed: { says: "the file store did not answer — try again", status: 503 },
};

/** A date and time with its zone: a bare date is a different moment in each one. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
/** Date.parse reads 30 February as 2 March, which would delete two days more than was asked. */
function realMoment(text: string): boolean {
  if (!MOMENT.test(text) || Number.isNaN(Date.parse(text))) return false;
  const day = text.slice(0, 10);
  const read = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(read) && new Date(read).toISOString().slice(0, 10) === day;
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "snapshot:write");
    requireWorkspace(tenant, workspace);
    const q = new URL(req.url).searchParams;
    const id = q.get("id");
    const before = q.get("before");
    // Exactly one, so that a request missing its value never deletes them all.
    if (q.getAll("id").length + q.getAll("before").length !== 1) return refuse("expected ?id= (one snapshot) or ?before= (those last sent before then), once", 400);
    if (id !== null && !/^[0-9a-f]{64}$/.test(id)) return refuse("id: the id POST …/snapshots answered (64 hex characters)", 400);
    if (before !== null && !realMoment(before)) return refuse("before: a date and time with its zone, such as 2026-12-10T00:00:00Z", 400);

    const out = await deleteSnapshots(tenant, workspace, id !== null ? { id } : { before: new Date(before!) });
    if (out.deleted.length)
      await audit("snapshot.deleted", {
        actor: actor.name,
        tenant,
        subject: workspace,
        detail: { workspace, count: out.deleted.length, snapshots: out.deleted, ...(before !== null ? { before } : {}) },
      });
    if (id !== null && !out.deleted.length) {
      const kept = out.kept[0];
      if (!kept) return refuse(`no snapshot ${id.slice(0, 12)}… in ${workspace}`, 404);
      return refuse(`snapshot ${id.slice(0, 12)}… was kept: ${KEPT[kept.reason].says}`, KEPT[kept.reason].status);
    }
    return NextResponse.json({ ok: true, ...out });
  } catch (err) {
    return errorResponse(err);
  }
}
