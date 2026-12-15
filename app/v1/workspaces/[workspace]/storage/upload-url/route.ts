import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, requirePermission } from "@/server/api";
import { getFile, requireWorkspace, uploadUrl } from "@/lib/storage";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { assertStorageFunded } from "@/platform/entitlement";

// Phase one of an upload: ask where to put the bytes.
//
// A non-null `url` is a presigned PUT — the browser sends the file straight
// to the bucket and then POSTs back to ../files to register it. Null means
// this deployment has no object store (the fs driver, i.e. a laptop), and the
// browser should PUT the bytes to ../storage?path= instead.
//
// The client hashes the file before asking, because the key is the hash: two
// people uploading the same 200MB catalogue store one object, and a retry
// after a dropped connection overwrites the same immutable key rather than
// leaving a half-written second one.
//
// And says how long it is (30 Oct 2026). The per-file limit and the quota are
// checked here, before a byte moves, and the length is signed into the URL,
// so the bucket refuses a PUT of any other length. Without it a presigned
// PUT took any size, and an object PUT and never registered sat in the
// bucket outside every limit. `size` stays optional so a CLI released
// before this keeps uploading (a newly required field is an API break):
// without it the URL is signed as before, and registerUpload still measures
// the real object against the limit and quota and deletes one it refuses.

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = (await requirePermission(req, "workspace:write")).tenant;
    // An object, or 400: a `null` body used to be a TypeError, a 500.
    const body = await jsonObject(req);
    if (typeof body.path !== "string" || !body.path || typeof body.sha !== "string" || !body.sha || (body.size !== undefined && typeof body.size !== "number")) {
      throw new ApiError("expected { path, sha, size? } — size is the file's length in bytes", 400);
    }
    // Storage past the plan is the top-ups' once plan credit pays Claude
    // only (FOL-784): no URL to upload with while they cannot pay another
    // day of what is stored (asked before the upload, so nothing is left in
    // the bucket unregistered). Without a size, the registration asks it on
    // the measured length. A missing project is still a 404 first.
    requireWorkspace(tenant, workspace);
    let prior = 0;
    try {
      prior = typeof body.size === "number" ? (getFile(tenant, workspace, body.path)?.size ?? 0) : 0;
    } catch {
      // A path the store refuses: uploadUrl says why below.
    }
    await assertStorageFunded(tenant, typeof body.size === "number" ? Math.max(0, body.size - prior) : 0);
    // A presigned PUT: a live credential for a few minutes, so a replay is not kept (a retry with the same
    // Idempotency-Key signs a fresh one, which is safe).
    return NextResponse.json({ url: await uploadUrl(tenant, workspace, body.path, body.sha, body.size as number | undefined) }, { headers: { [NO_REPLAY_HEADER]: "1" } });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
