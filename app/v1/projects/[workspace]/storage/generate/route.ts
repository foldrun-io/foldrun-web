import fs from "node:fs";
import { workspaceDir } from "@/lib/store";
import { NextRequest, NextResponse } from "next/server";
import { ApiError, actorOf, errorResponse, requirePermission } from "@/server/api";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { chargeFor } from "@/server/extract";
import { getFile, listStorage, putFile, readRecordBytes, requireWorkspace } from "@/lib/storage";
import { assertStorageFunded } from "@/platform/entitlement";
import { generate, prepareGenerate, GenerateError, GENERATE_MAX } from "@/platform/generate";

// Keep numeric tokens through prepareGenerate's JSON.stringify.
function parseSpecJson(text: string) {
  return JSON.parse(text, (_key, value, context?: { source: string }) =>
    typeof value === "number" ? (JSON as JSON & { rawJSON(token: string): unknown }).rawJSON(context!.source) : value,
  );
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:write");
    requireWorkspace(tenant, workspace);
    const expectedOwner = fs.statSync(workspaceDir(tenant, workspace));
    let raw!: Uint8Array;
    const body = await jsonObject(req, { maxBytes: GENERATE_MAX, capture: bytes => { raw = bytes; } });
    if (body.quote !== undefined && typeof body.quote !== "boolean") throw new ApiError("quote must be boolean", 400);
    if (body.path !== undefined) {
      await requirePermission(req, "project:read");
      if (typeof body.path !== "string" || ["markdown", "spec", "files"].some((k) => k in body))
        throw new ApiError("Use one storage path or inline input.", 400);
      const record = getFile(tenant, workspace, body.path);
      if (!record) throw new ApiError("Source file not found", 404);
      if (record.secret) throw new ApiError("Cannot generate from a marked secret.", 409);
      if (record.size > GENERATE_MAX) throw new ApiError("Source exceeds 4 MiB", 413);
      const bytes = await readRecordBytes(tenant, workspace, record);
      if (!bytes) throw new ApiError("Source file not found", 404);
      if (body.format === "zip") body.files = [{ name: record.path.split("/").pop(), base64: bytes.toString("base64") }];
      else {
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (/\.json$/i.test(record.path)) {
            body.spec = parseSpecJson(text);
          } else if (body.format === "svg" || (body.format === "png" && /\.svg$/i.test(record.path))) body.spec = { svg: text };
          else if (/\.html?$/i.test(record.path) && (body.format === "pdf" || body.format === "png")) body.spec = { html: text };
          else body.markdown = text;
        } catch {
          throw new ApiError("Choose UTF-8 text or a valid JSON spec.", 400);
        }
      }
    } else if ("spec" in body) {
      // Only the spec is forwarded verbatim. Billing fields stay ordinary numbers.
      body.spec = parseSpecJson(new TextDecoder().decode(raw)).spec;
    }
    const { name, usd } = prepareGenerate(body);
    if (listStorage(tenant, workspace).some(f => f.path === name || f.path.startsWith(name + "/"))) throw new ApiError("Choose a new filename.", 409);
    if (body.quote === true) return NextResponse.json({ name, usd });
    const charge = await chargeFor(tenant, actor);
    if (!("who" in charge)) throw new ApiError("Key revoked", 401);
    const who = await actorOf(req);
    const writer = who.includes("@") ? `user:${who}` : who;
    return await generate(
      body,
      charge,
      async (bytes, filename, price) => {
        const file = await putFile(tenant, workspace, filename, bytes, writer, {
          createOnly: true,
          expectedOwner,
          admit: (n) => assertStorageFunded(tenant, n),
        });
        return NextResponse.json({ wrote: file.path, size: file.size, usd: price });
      },
      req.signal,
    );
  } catch (err) {
    return errorResponse(err instanceof GenerateError ? new ApiError(err.message, err.status) : err, req);
  }
}

export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
