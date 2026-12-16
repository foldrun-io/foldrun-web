import { posix } from "node:path";
import { createHash } from "node:crypto";
import { decodeAttachment, fileBytes, isSkillAsset, type SentFile } from "@/lib/deploy-file";
import { ApiError } from "./api.ts";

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
