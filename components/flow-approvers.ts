import { keySpan, dropEmptyBlock } from "@/lib/frontmatter-text";
import { readFront, splitDoc } from "./asset-fields.ts";

export function approvalDraft(raw: string) {
  const { data, error } = readFront(raw);
  const doc = splitDoc(raw);
  // The runtime recognizes a BOM before the opening fence.
  if (error || doc.front === null && /^\uFEFF?---(?!-)/.test(raw)) return null;
  const nested = (data.governance as { approvers?: unknown } | undefined)?.approvers;
  if (data.approvers !== undefined && nested !== undefined) return null;
  const value = data.approvers ?? nested;
  const values = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  if (values.some(name => typeof name !== "string")) return null;
  const lines = doc.front ? doc.front.split(/\r?\n/) : [];
  const first = lines.find(line => line.trim() && !/^\s*#/.test(line));
  // The picker edits block mappings in place. Flow mappings and other YAML
  // layouts stay editable in the source editor.
  if (first && !/^ *(?:[\w.-]+|"[^"]+"|'[^']+') *:(?:\s|$)/.test(first)) return null;
  const base = first?.match(/^ */)?.[0] ?? "";
  try {
    const relative = (line: string) => line.startsWith(base) ? line.slice(base.length) : line;
    const span = keySpan(lines.map(relative), "approvers");
    if ((value !== undefined && !span) || span && lines.slice(span.at, span.end).some(line => line.includes("#"))) return null;
    return { values: [...new Set<string>(values.map(name => name.trim().toLowerCase()).filter(Boolean))], set: (names: string[]) => {
      const next = [...lines];
      const entry = names.length ? [`${base}${span?.indent ?? ""}approvers: ${JSON.stringify(names)}`] : [];
      const at = span?.at ?? next.length;
      next.splice(at, span ? span.end - span.at : 0, ...entry);
      if (!names.length && span?.block != null && dropEmptyBlock(next.map(relative), span.block).length < next.length) {
        next.splice(span.block, 1);
      }
      const eol = raw.includes("\r\n") ? "\r\n" : "\n";
      const fences = doc.head.split(/\r?\n/);
      return [fences[0] || "---", ...next, fences.at(-2) ?? "---", doc.body].join(eol);
    } };
  } catch {
    return null; // An inline job block stays editable in the source editor.
  }
}
