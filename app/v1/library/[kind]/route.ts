import { versionedJson } from "@/server/api-version";
import { withSourceLock } from "@/lib/source-lock";
import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, actorOf, requireAccountWide, refuse } from "@/server/api";
import { startingFiles } from "@/server/starters";
import {
  LIBRARY_KINDS,
  listLibrary,
  readLibraryFileSent,
  writeLibraryFile,
  libraryFileExists,
  deleteLibraryPath,
  type LibraryKind,
} from "@/lib/library";
import { idempotent } from "@/server/idempotency";
import { jsonObject, optionalString } from "@/server/body";
import { fileSha256, requireAttachmentVersion, writeContent } from "@/server/source-file";

function kindOf(raw: string): LibraryKind {
  if (!LIBRARY_KINDS.includes(raw as LibraryKind)) {
    throw new ApiError(`unknown library kind "${raw}" — expected ${LIBRARY_KINDS.join(" | ")}`, 404);
  }
  return raw as LibraryKind;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  try {
    // The library is every workspace's: a key or app limited to some workspaces reads none of it.
    const tenant = (await requireAccountWide(req, "project:read")).tenant;
    const kind = kindOf((await ctx.params).kind);
    const rel = req.nextUrl.searchParams.get("path");
    if (rel) {
      const file = readLibraryFileSent(tenant, kind, rel);
      return versionedJson(req, { path: rel, ...file, sha256: fileSha256(file) });
    }
    return versionedJson(req, { kind, entries: listLibrary(tenant, kind) });
  } catch (err) {
    return errorResponse(err);
  }
}

// POST creates from a template (dashboard "New"); PUT writes exact content.
async function postOnce(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const kind = kindOf((await ctx.params).kind);
    // An object with string fields, or 400 — a `null` body used to be a 500.
    const raw = await jsonObject(req);
    const body = { name: optionalString(raw, "name"), template: optionalString(raw, "template"), language: optionalString(raw, "language") };
    if (!body.name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(body.name)) {
      return refuse("expected { name } in kebab-case", 400);
    }
    // "Start from" — a gallery entry as the starting content, renamed to what
    // the author called it. An unknown template falls back to the blank one
    // rather than failing: the name is the thing they asked for.
    // One "start from" axis carries both cases: a blank tool of a given
    // transport, or a gallery entry adapted under the author's name.
    // startingFiles answers in paths relative to a WORKSPACE root, so a tool
    // comes back as `tools/x/tool.md`. writeLibraryFile is already inside the
    // kind's directory, so passing that through wrote
    // `library/tools/tools/x/tool.md` — a real tool at a path the loader
    // cannot see, which is how "New tool" at account scope silently produced
    // nothing. Strip the kind the caller already knows.
    const files = startingFiles(kind, body.name, body.template, body.language).map((f) => ({
      ...f,
      file: f.file.startsWith(`${kind}/`) ? f.file.slice(kind.length + 1) : f.file,
    }));
    // Creating over something that exists is not creating. The old behaviour
    // overwrote the definition and left the previous program beside it —
    // making a tool again in a different language left an orphaned run.mjs
    // that nothing referenced and nothing cleaned up.
    return await withSourceLock(tenant, "@library", async () => {
      const clash = files.find((f) => libraryFileExists(tenant, kind, f.file));
      if (clash) {
        return refuse(`${clash.file} already exists — pick another name`, 409);
      }
      for (const f of files) writeLibraryFile(tenant, kind, f.file, writeContent(`${kind}/${f.file}`, f.content, f.encoding));
      return NextResponse.json({ ok: true, path: files[0].file });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const kind = kindOf((await ctx.params).kind);
    const body = await jsonObject(req);
    if (typeof body.path !== "string" || !body.path || typeof body.content !== "string") {
      return refuse("expected { path, content }", 400);
    }
    const { path } = body;
    if (body.encoding !== undefined) requireAttachmentVersion(req);
    const content = writeContent(`${kind}/${path}`, body.content, body.encoding);
    // `ifMatch: null`: the caller saw no file there (a new file, a missing
    // run: program). One that exists is refused, never emptied (Codex, 13 Dec 2026).
    const by = await actorOf(req);
    return await withSourceLock(tenant, "@library", async () => {
      if (body.ifMatch === null && libraryFileExists(tenant, kind, path)) {
        return refuse(`${path} already exists`, 409);
      }
      // `ifMatch: <sha256>`: the hash GET answered when the caller read it. A
      // file changed since (or gone) is refused, so a restore from Versions
      // never overwrites a newer save.
      if (typeof body.ifMatch === "string") {
        const now = libraryFileExists(tenant, kind, path) ? fileSha256(readLibraryFileSent(tenant, kind, path)) : null;
        if (now !== body.ifMatch) return refuse(`${path} changed since it was read`, 409);
      } else if (body.ifMatch !== undefined && body.ifMatch !== null) {
        return refuse("ifMatch is the sha256 GET answered, or null", 400);
      }
      // `message`: what the version is called in Versions (a restore names the one it came from).
      const message = optionalString(body, "message");
      writeLibraryFile(tenant, kind, path, content, { by, ...(message ? { message } : {}) });
      return NextResponse.json({ ok: true, path });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const kind = kindOf((await ctx.params).kind);
    const body = await jsonObject(req);
    if (!body.path || typeof body.path !== "string") return refuse("expected { path }", 400);
    // Attributed like a write: a deletion is a revision too.
    const target = body.path;
    const by = await actorOf(req);
    return await withSourceLock(tenant, "@library", async () => {
      deleteLibraryPath(tenant, kind, target, { by });
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
