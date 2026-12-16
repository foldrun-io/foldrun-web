import { posix } from "node:path";
import { createHash } from "node:crypto";
import { decodeAttachment, fileBytes, isSkillAsset, type SentFile } from "@/lib/deploy-file";
import { ApiError } from "./api.ts";
import { pinnedBefore, SKILL_ATTACHMENTS_VERSION } from "./api-version.ts";

/** Incoming bytes require an explicit opt-in, even on a current account pin.
 * Server-side templates use writeContent directly and need no client header. */
export function requireAttachmentVersion(req: Request): void {
  if (!req.headers.get("foldrun-version")?.trim() || pinnedBefore(req, SKILL_ATTACHMENTS_VERSION)) {
    throw new ApiError(`Skill attachments require Foldrun-Version: ${SKILL_ATTACHMENTS_VERSION} or later. Update the CLI.`, 400);
  }
}

/** Both source and the library compare ifMatch against the original bytes. */
export const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
export const fileSha256 = (file: SentFile) => sha256(fileBytes(file));

export function writeContent(path: string, content: string, encoding: unknown): string | Buffer {
  // A skill's attachment is always read back as base64: text sent for it is a client that did not
  // decode what it read, and writing it would replace the image with its own base64 (Claude review).
  const normalized = posix.normalize(path);
  if (encoding === undefined && isSkillAsset(normalized)) throw new ApiError(`${path}: a skill attachment is sent with encoding: "base64"`, 400);
  if (encoding === undefined) return content;
  const result = decodeAttachment(normalized, content, encoding);
  if ("problem" in result) throw new ApiError(`${path}: ${result.problem}`, 400);
  return result.bytes;
}
