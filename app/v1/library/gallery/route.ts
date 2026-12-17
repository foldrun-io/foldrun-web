import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { errorResponse, actorOf, requireAccountWide, refuse } from "@/server/api";
import { GALLERY, galleryDrift, galleryFiles, galleryTool, writeGalleryCopy } from "@/platform/gallery";
import { documentMetadata } from "@/lib/document-header";
import matter from "@/lib/matter";
import { readSkillFront } from "@/lib/skill-fields";
import { libraryFileExists, readLibraryFileSent } from "@/lib/library";
import { idempotent } from "@/server/idempotency";
import { jsonObject, optionalString } from "@/server/body";

function galleryMetadata(t: (typeof GALLERY)[number]) {
  try {
    const { data } = t.kind === "skills" ? readSkillFront(t.content) : matter(t.content);
    return documentMetadata(data.metadata);
  } catch {
    return {};
  }
}

/**
 * The gallery itself: every tool and skill the platform ships to every
 * account, whole — definition and program, or SKILL.md and its references —
 * and whether this account keeps its own copy.
 * The CLI lays it down on a laptop so `foldrun run` finds `web` and
 * the rest the way a run on the platform does, without installing anything.
 */
export async function GET(req: NextRequest) {
  try {
    const tenant = (await requireAccountWide(req, "project:read")).tenant;
    const reader = (kind: "tools" | "skills") => (rel: string) => (libraryFileExists(tenant, kind, rel) ? readLibraryFileSent(tenant, kind, rel) : null);
    const tools = GALLERY.map((t) => ({
      name: t.name,
      kind: t.kind,
      title: t.title,
      description: t.description,
      ...galleryMetadata(t),
      files: galleryFiles(t),
      installed: t.kind === "tools" || t.kind === "skills" ? (galleryDrift(t.file, reader(t.kind), t.kind)?.status ?? null) : null,
    }));
    return versionedJson(req, { tools });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Bring an installed gallery tool up to the version the platform ships.
 * An install is a copy, so an upgrade is a second copy, written through
 * writeLibraryFile so the revision log records who and when — and the
 * previous content is one revision back if it was a customisation after
 * all. Only the account library: a workspace's own copy is the workspace's
 * to change through its repo.
 */
async function postOnce(req: NextRequest) {
  try {
    const tenant = (await requireAccountWide(req, "instructions:write")).tenant;
    const name = optionalString(await jsonObject(req), "tool");
    const tool = name ? galleryTool(name) : undefined;
    if (!tool) return refuse(`no gallery tool named "${name ?? ""}"`, 404);
    const by = await actorOf(req);
    const message = `upgraded ${tool.name} to the gallery's current version`;
    // Stamped, so the automatic sync after a deploy knows this copy is the
    // gallery's and keeps it current from now on.
    writeGalleryCopy(tenant, tool, { by, message });
    return NextResponse.json({ ok: true, path: tool.file });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
