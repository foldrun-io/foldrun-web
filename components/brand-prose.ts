// The docs pages inside the dashboard render foldrun-docs' markdown as it
// is written. On CloudAgent's hosts the product's name in prose becomes the
// page's brand; code, commands, addresses, packages and env names stay as
// written, by the same rules as the language files' {brand} (4 Dec 2026,
// docs/cloudagent-koder-plan.md). On foldrun's hosts the text is untouched.

import { brandName, currentBrand } from "@/i18n";

// The bare name as a word: not part of a host, path, flag, env name, header
// or package, and not a sentence-ending "foldrun." that is really foldrun.io.
const WORD = /(?<![\w.@/\-`$])foldrun(?![\w\-/@`])(?!\.\w)/g;
// "foldrun login", "foldrun deploy", "the foldrun CLI": a command or the CLI.
const COMMAND = /^\s+(?:CLI|cli|hook|invoke|runs|login|logout|code|deploy|check|run|eval|keys|team|secrets|init|docs|mcp|probe|audit|update|me|flow|agent|account|api|browser|sessions|import|export|webhooks|schedule|storage|library|skills|tools|evals|version|status|help)\b/;
const BEFORE_COMMAND = /(?:npm i -g|npm install -g|install -g|mcp add|--transport http|--header|\$)\s*$/;

/** One line of prose (no fenced code): inline code and link targets kept. */
function line(text: string, name: string): string {
  // `code`, ](link target), <url> and bare URLs are left as written.
  return text
    .split(/(`[^`]*`|\]\([^)]*\)|<[^>\s]+>|https?:\/\/\S+)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(WORD, (m, at: number) =>
            COMMAND.test(part.slice(at + m.length)) || BEFORE_COMMAND.test(part.slice(0, at)) ? m : name,
          ),
    )
    .join("");
}

/** Markdown with the brand's name in its prose; unchanged on foldrun. */
export function brandProse(markdown: string): string {
  if (currentBrand() !== "cloudagent") return markdown;
  const name = brandName();
  let fenced = false;
  return markdown
    .split("\n")
    .map((l) => {
      if (/^\s*(```|~~~)/.test(l)) {
        fenced = !fenced;
        return l;
      }
      // An indented code block (4 spaces or a tab) is code too.
      return fenced || /^( {4}|\t)/.test(l) ? l : line(l, name);
    })
    .join("\n");
}
