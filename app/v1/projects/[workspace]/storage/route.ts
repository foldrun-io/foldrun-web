import { NextRequest, NextResponse } from "next/server";
import { admit, type Permit } from "@/platform/admission";
import { assertStorageFunded } from "@/platform/entitlement";
import { requireTenant, errorResponse, requirePermission, actorOf, refuse } from "@/server/api";
import {
  listStorage,
  putFile,
  registerUpload,
  deleteFile,
  renameStoragePath,
  usedBytes,
  driverFor,
  requireWorkspace,
} from "@/lib/storage";
import { bodyCut } from "@/server/body-limit";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

// The file store's HTTP surface. Three verbs, one noun:
//
//   GET     what this workspace holds, plus the quota line the UI draws
//   POST    register bytes the browser already PUT straight to the bucket
//   PUT     take the bytes here instead — the fs driver, and the fallback
//           for anyone without a presigned upload
//   DELETE  drop a file
//
// Uploads prefer the direct path (see files/upload-url) because proxying a
// 400MB PDF through the dashboard process costs its memory, its request
// timeout and, on the hosted platform, the same bytes twice on the wire.

/** Who did this, for the record's `by`. Runs stamp themselves `run:<id>`.
 *  An API key has a tenant but no person behind it, so it says so rather
 *  than borrowing someone's name. */
/** Who wrote a file, as the storage listing shows it: `user:<email>` for a
 *  person and for a key minted by one (actorOf resolves the key's minter),
 *  else `key:<label>`. It used to say "api-key" for every CLI upload. */
async function actor(req: NextRequest): Promise<string> {
  const who = await actorOf(req);
  return who.includes("@") ? `user:${who}` : who;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = await requireTenant(req);
    // A name with no workspace is a 404, here and on every write (core
    // storage.ts requireWorkspace, 30 Oct 2026) — not an empty store.
    requireWorkspace(tenant, workspace);
    return NextResponse.json({
      files: listStorage(tenant, workspace),
      driver: driverFor(tenant, workspace).kind,
      used: usedBytes(tenant, workspace),
      quotaMb: Number(process.env.FOLDRUN_STORAGE_QUOTA_MB ?? 5120),
      maxMb: Number(process.env.FOLDRUN_STORAGE_MAX_MB ?? 512),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let permit: Permit | undefined;
  try {
    const { workspace } = await ctx.params;
    const tenant = (await requirePermission(req, "project:write")).tenant;
    permit = await admit("upload", tenant);
    // An object with string path and sha, or 400 — a `null` body was a 500.
    const body = await jsonObject(req);
    if (typeof body.path !== "string" || !body.path || typeof body.sha !== "string" || !body.sha || typeof body.size !== "number" || (body.uploadId !== undefined && typeof body.uploadId !== "string")) {
      return refuse("expected { path, sha, size, uploadId? }", 400);
    }
    // Signed uploads are registered against the issued id and measured snapshot.
    const file = await registerUpload(tenant, workspace, body.path, body.sha, body.size, await actor(req), { uploadId: body.uploadId as string | undefined, admit: (n) => assertStorageFunded(tenant, n) });
    return NextResponse.json({ file });
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let permit: Permit | undefined;
  try {
    const { workspace } = await ctx.params;
    const tenant = (await requirePermission(req, "project:write")).tenant;
    permit = await admit("upload", tenant);
    const rel = req.nextUrl.searchParams.get("path");
    if (!rel) return refuse("expected ?path=", 400);
    const bytes = Buffer.from(await req.arrayBuffer());
    if (bytes.length === 0) return refuse("empty body", 400);
    // The proxy refused a declared length over the limit; a chunked body
    // reaches here cut short and looking whole (server/body-limit.ts).
    const cut = bodyCut(req.headers.get("content-length"), bytes.length);
    if (cut) return refuse(cut.error, cut.status);
    // Storage past the plan is the top-ups' once plan credit pays Claude
    // only (FOL-784): a new file waits while they cannot pay another day.
    // Asked by the store after the project's 404 and its own limits, on
    // what the file adds (a retry of the same bytes adds nothing).
    const file = await putFile(tenant, workspace, rel, bytes, await actor(req), { admit: (n) => assertStorageFunded(tenant, n) });
    return NextResponse.json({ file });
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { tenant } = await requirePermission(req, "project:write");
    const { workspace } = await ctx.params;
    const { from, to, dryRun } = await jsonObject(req);
    if (typeof from !== "string" || typeof to !== "string" || (dryRun !== undefined && typeof dryRun !== "boolean")) {
      return refuse("expected { from, to, dryRun? }", 400);
    }
    return NextResponse.json(await renameStoragePath(tenant, workspace, from, to, dryRun));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = (await requirePermission(req, "project:write")).tenant;
    const rel = req.nextUrl.searchParams.get("path");
    if (!rel) return refuse("expected ?path=", 400);
    requireWorkspace(tenant, workspace);
    const gone = await deleteFile(tenant, workspace, rel);
    if (!gone) return refuse("no such file", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}

