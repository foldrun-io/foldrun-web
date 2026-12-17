import path from "node:path";
import { isUtf8 } from "node:buffer";
import { LIBRARY_TEXT_EXT } from "@/lib/library";
import { accountDir, accountFileSealed, assertCanonicalCase } from "@/lib/store";
import { readPlain, UnsafeFileError } from "@/lib/safe-open";

export function readRetiredLibraryScript(tenant: string, rel: string, maxBytes?: number) {
  if (!LIBRARY_TEXT_EXT.test(rel) || rel.includes("\\") || rel.split("/").some(part => !part || part === "." || part === "..")) return null;
  const file = "library/scripts/" + rel;
  if (accountFileSealed(file)) return null;
  try {
    assertCanonicalCase(rel);
    const root = accountDir(tenant);
    const bytes = readPlain(path.join(root, file), { root, noParentLinks: true, maxBytes });
    return isUtf8(bytes) ? { text: bytes.toString("utf8") } : null;
  } catch (err) {
    if (err instanceof UnsafeFileError && err.message.endsWith(`larger than ${maxBytes} bytes`)) return { tooLarge: true } as const;
    return null;
  }
}
