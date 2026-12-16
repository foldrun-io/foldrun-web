import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, requirePermission } from "@/server/api";
import { uploadTicket } from "@/lib/storage";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { assertStorageFunded } from "@/platform/entitlement";

// Phase one of an upload: ask where to put the bytes.
//
// A non-null URL accepts the direct PUT. POST ../storage afterwards with
// the same path, sha and size and the returned uploadId. Registration checks the bytes and publishes
// the verified blob. On fs, PUT the bytes to ../storage?path= instead.
//
// When a size is given, the limits apply before signing and the bucket
// enforces that length. Registration always uses the measured size.

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = (await requirePermission(req, "workspace:write")).tenant;
    // An object, or 400: a `null` body used to be a TypeError, a 500.
    const body = await jsonObject(req);
    if (typeof body.path !== "string" || !body.path || typeof body.sha !== "string" || !body.sha || (body.size !== undefined && typeof body.size !== "number")) {
      throw new ApiError("expected { path, sha, size? } — size is the file's length in bytes", 400);
    }
    // A presigned PUT: a live credential for a few minutes, so a replay is not kept (a retry with the same
    // Idempotency-Key signs a fresh one, which is safe).
    const ticket = await uploadTicket(tenant, workspace, body.path, body.sha, body.size as number | undefined, {
      // Storage past the plan is the top-ups' once plan credit pays Claude
      // only (FOL-784): no URL while they cannot pay another day of what is
      // stored — asked after the store's own checks, before it signs one;
      // without a size, the registration asks on the measured length.
      admit: (n) => assertStorageFunded(tenant, n),
    });
    return NextResponse.json(ticket ?? { url: null }, { headers: { [NO_REPLAY_HEADER]: "1" } });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
