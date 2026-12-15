import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse, refuse } from "@/server/api";
import { assertMayReadFile } from "@/server/secret-files";
import path from "node:path";
import { getFile, downloadUrl, openRecord, recordSize, previewType, requireWorkspace } from "@/lib/storage";
import { byteRange } from "@/server/byte-range";
import { contentDisposition } from "@/server/content-disposition";

// Downloads. On an object store this redirects to a short-lived signed URL so
// the bytes never touch this process; on the fs driver it streams them.
//
// Both paths send `Content-Disposition: attachment`, and the signed URL is
// signed *with* that header override so it cannot be stripped by editing the
// link. This is not politeness about save dialogs — an agent that writes
// report.html is otherwise publishing a page on the dashboard's own origin,
// with the session cookie attached. A file store hands out files; it never
// renders one.

// What the gate may render inline: pictures as pictures, text as plain text
// (never text/html — a stored page must not become a page from here).
const IMAGE_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
  ".md": "text/plain; charset=utf-8", ".mdx": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8",
  ".json": "text/plain; charset=utf-8",
};

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "workspace:read");
    const rel = req.nextUrl.searchParams.get("path");
    if (!rel) return refuse("expected ?path=", 400);
    requireWorkspace(tenant, workspace);

    const record = getFile(tenant, workspace, rel);
    if (!record) return refuse("no such file", 404);
    assertMayReadFile(record, actor);

    // ?inline=1: the gate shows the thumbnail or the spec a step is about to
    // publish. Only the types above, only by extension, still sandboxed — a
    // stored HTML file is never rendered as a page from here.
    const inline = req.nextUrl.searchParams.get("inline") === "1";
    // Every picture core previews (AVIF, APNG, BMP, … as well as the five
    // above) is streamed from here, never redirected to the store: the page's
    // img-src does not name the store, and should not need to.
    const preview = previewType(record.path);
    const imageType = IMAGE_TYPES[path.extname(record.path).toLowerCase()] ?? (preview?.startsWith("image/") ? preview : undefined);

    // Video, audio and PDF preview as themselves in the storage browser —
    // types that run no script, with the type forced by extension. On an
    // object store the browser is sent to a signed link that says inline
    // (the bytes never pass through here); on this server they are served
    // with byte ranges, which is how a video element seeks.
    const media = inline && !imageType ? preview : null;
    if (media) {
      const signed = await downloadUrl(tenant, workspace, record, { inline: true });
      if (signed) return NextResponse.redirect(signed, 302);
      // Streamed, a range at a time when one is asked for (30 Oct 2026): the
      // whole object was read into memory per request, and a video seeks
      // with many.
      const size = await recordSize(tenant, workspace, record);
      if (size === null) return refuse("no such file", 404);
      const headers: Record<string, string> = {
        "content-type": media,
        "accept-ranges": "bytes",
        "content-disposition": contentDisposition("inline", path.basename(record.path)),
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=60",
      };
      const range = byteRange(req.headers.get("range"), size);
      if (range === "bad") return new NextResponse(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      const opened = await openRecord(tenant, workspace, record, range);
      if (!opened) return refuse("no such file", 404);
      if (range) {
        return new NextResponse(opened.body, { status: 206, headers: { ...headers, "content-length": String(range.end - range.start + 1), "content-range": `bytes ${range.start}-${range.end}/${size}` } });
      }
      return new NextResponse(opened.body, { headers: { ...headers, "content-length": String(opened.size) } });
    }

    // An inline preview is served from here even on an object store. The
    // gate reads it with fetch() and a tenant header, and a redirect to the
    // store's origin turns that into a cross-origin request the store
    // refuses — the picture beside it loaded because <img> follows redirects
    // without asking. A preview is small by construction (the gate names a
    // cover and a spec); the download proper still redirects so big files
    // never pass through this process.
    if (!(inline && imageType)) {
      const signed = await downloadUrl(tenant, workspace, record);
      if (signed) return NextResponse.redirect(signed, 302);
    }

    // Streamed, not read whole (30 Oct 2026): on the fs driver this is every
    // download, and an inline preview on a bucket used to buffer an object of
    // whatever size was PUT under the key.
    const opened = await openRecord(tenant, workspace, record);
    if (!opened) return refuse("no such file", 404);
    return new NextResponse(opened.body, {
      headers: {
        "content-type": inline && imageType ? imageType : "application/octet-stream",
        "content-length": String(opened.size),
        "content-disposition": contentDisposition(inline && imageType ? "inline" : "attachment", path.basename(record.path)),
        // Belt and braces: no sniffing back to text/html on an old browser.
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
