import { planLibraryRename } from "@/lib/source-rename";
import { listWorkspaces } from "@/lib/store";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, auditPolicyEvents } from "@/server/workspace-policy";
import { versionedJson } from "@/server/api-version";
import { withSourceLock } from "@/lib/source-lock";
import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, actorOf, requireAccountWide, refuse, refuseWith } from "@/server/api";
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
import { jsonObject, optionalString } from "@/server/body";
import { fileSha256, requireAttachmentVersion, writeContent } from "@/server/source-file";

function kindOf(raw: string): LibraryKind {
  if (!LIBRARY_KINDS.includes(raw as LibraryKind)) {
    throw new ApiError(`unknown library kind "${raw}" — expected ${LIBRARY_KINDS.join(" | ")}`, 404);
  }
  return raw as LibraryKind;
}

export async function GET(req: NextRequest, rawKind: string) {
  try {
    // The library is every workspace's: a key or app limited to some workspaces reads none of it.
    const tenant = (await requireAccountWide(req, "project:read")).tenant;
    const kind = kindOf(rawKind);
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
export async function POST(req: NextRequest, rawKind: string) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const kind = kindOf(rawKind);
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

export async function PUT(req: NextRequest, rawKind: string) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const kind = kindOf(rawKind);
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

export async function DELETE(req: NextRequest, rawKind: string) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const kind = kindOf(rawKind);
    const body = await jsonObject(req);
    if (!body.path || typeof body.path !== "string") return refuse("expected { path }", 400);
    // Attributed like a write: a deletion is a revision too.
    const target = body.path;
    const by = await actorOf(req);
    return await withSourceLock(tenant, "@library", async () => {
      if (!deleteLibraryPath(tenant, kind, target, { by })) return refuse(`no such file: ${target}`, 404);
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: NextRequest, rawKind: string) {
  try {
    const {tenant, actor} = await requireAccountWide(req, "instructions:write");
    const kind = kindOf(rawKind);
    const {from, to, updateReferences = true, dryRun = false} = await jsonObject(req);
    if (typeof from !== "string" || typeof to !== "string" || typeof dryRun !== "boolean" || typeof updateReferences !== "boolean") return refuse("expected { from, to, updateReferences?, dryRun? }", 400);
    const by = await actorOf(req);
    return await withSourceLock(tenant, "@library", async () => {
      const projects = updateReferences ? listWorkspaces(tenant).map(w => w.name).sort() : [];
      const run = async () => {
        const prepare = () => planLibraryRename(tenant, kind + "/" + from, kind + "/" + to, updateReferences, projects);
        const plan = prepare();
        const events: ReturnType<typeof assertMayChangeWorkspacePolicy> = [];
        const denied: string[] = [];
        for (const [project, edits] of plan.projectFiles) {
          const writes = edits.map(f => ({path:f.path, content:f.after!}));
          await assertPlanLimitsOnWrite(tenant, project, writes, "merge");
          try {
            events.push(...assertMayChangeWorkspacePolicy(actor, tenant, project, writes, "merge"));
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 403)) throw err;
            denied.push(project);
          }
        }
        if (denied.length) return refuseWith("the rename needs write access to the listed projects", 403, { projects: denied });
        const current = prepare();
        if (JSON.stringify([plan.files, [...plan.projectFiles]]) !== JSON.stringify([current.files, [...current.projectFiles]])) throw new ApiError("source changed while checking the move", 409);
        if (!dryRun) {
          current.commit({by});
          await auditPolicyEvents(events, actor.name, tenant);
        }
        return NextResponse.json({ok:true, path:to, moves:current.moves, changed:current.changed});
      };
      const lock = (i: number): Promise<NextResponse> => i === projects.length ? run() : withSourceLock(tenant, projects[i], () => lock(i + 1));
      return lock(0);
    });
  } catch (err) { return errorResponse(err); }
}
