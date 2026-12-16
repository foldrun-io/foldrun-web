// The versions of the team library's files, newest first — and one in full.
// The same shape as a project's /history; the library keeps one history for
// every shelf (core library.ts records each write as `<kind>/<path>`), so a
// path here is on this kind's shelf, as every other library route takes it.
//
//   GET ?path=<file>      versions that touched that file
//   GET ?id=<revision>    one version: before, after and a line diff
//   GET ?id=&path=        that version, narrowed to one file's diff
//
// Restoring one is a save of its text through PUT /v1/library/<kind>, so the
// restore is itself a version.

import { NextRequest, NextResponse } from "next/server";
import { requireAccountWide, errorResponse, refuse } from "@/server/api";
import { intParam } from "@/server/query";
import { LIBRARY_KINDS, type LibraryKind } from "@/lib/library";
import { diffLines, listRevisions, readRevision } from "@/lib/history";

export const dynamic = "force-dynamic";

/** The scope core records library writes under. */
const LIBRARY_SCOPE = "@library";
/** How far back a shelf-wide list looks in the history every shelf shares. */
const SHELF_WINDOW = 5000;
/** A line diff costs before × after lines; past this, a version reads as replaced. */
const DIFF_CELLS = 4_000_000;

/** diffLines, bounded: a long file's diff is all of it out, all of it in. */
function boundedDiff(before: string, after: string) {
  const a = before.split("\n").length;
  const b = after.split("\n").length;
  if (a * b <= DIFF_CELLS) return diffLines(before, after);
  return [
    ...(before ? before.split("\n").map((text) => ({ kind: "del" as const, text })) : []),
    ...(after ? after.split("\n").map((text) => ({ kind: "add" as const, text })) : []),
  ];
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  try {
    const raw = (await ctx.params).kind;
    if (!LIBRARY_KINDS.includes(raw as LibraryKind)) return refuse(`unknown library kind "${raw}" — expected ${LIBRARY_KINDS.join(" | ")}`, 404);
    const kind = raw as LibraryKind;
    const tenant = (await requireAccountWide(req, "workspace:read")).tenant;
    const id = req.nextUrl.searchParams.get("id");
    const rel = req.nextUrl.searchParams.get("path");
    if (rel !== null && (!rel || rel.startsWith("/") || rel.split("/").includes(".."))) return refuse("illegal path", 400);
    // The history's own key for a file: its shelf, then its path on it.
    const forPath = rel ? `${kind}/${rel}` : undefined;
    // A path on this shelf, given back as the caller named it.
    const onShelf = (p: string) => (p.startsWith(`${kind}/`) ? p.slice(kind.length + 1) : p);

    if (id) {
      const rev = await readRevision(tenant, LIBRARY_SCOPE, id);
      // A version of another shelf's files is not this shelf's to show.
      const mine = rev?.files.filter((f) => (forPath ? f.path === forPath : f.path.startsWith(`${kind}/`)));
      if (!rev || !mine?.length) return refuse("no such version", 404);
      const files = mine.map((f) => ({ ...f, path: onShelf(f.path), diff: boundedDiff(f.before ?? "", f.after ?? "") }));
      return NextResponse.json({ ...rev, files });
    }

    const limit = intParam(req.nextUrl.searchParams.get("limit"), 100, 1, 500);
    // Without a path: this shelf's versions only, from the latest SHELF_WINDOW
    // of the history every shelf shares (a path reads that file's whole list).
    const list = await listRevisions(tenant, LIBRARY_SCOPE, { forPath, limit: forPath ? limit : SHELF_WINDOW });
    const revisions = list
      .map((r) => ({ ...r, paths: (r.paths ?? []).filter((p) => p.startsWith(`${kind}/`)).map(onShelf) }))
      .filter((r) => r.paths.length > 0)
      .slice(0, limit);
    return NextResponse.json({ revisions });
  } catch (err) {
    return errorResponse(err);
  }
}
