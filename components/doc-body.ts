/** A docs page as shown: its frontmatter and HTML comments are for the docs
 *  build only, and rendered as text before ("--- title: …", "<!-- Generated …").
 *  A comment inside a code fence or `code` is an example, and stays. */
export function withoutBuildOnly(md: string): string {
  const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  // Fenced blocks are kept whole; the rest is scanned (a comment may quote a
  // command in backticks, so a comment is consumed to its closer first).
  return body
    // A fence may be indented (inside a list), as the renderer reads it.
    .split(/(^[ \t]*```[\s\S]*?^[ \t]*```|^[ \t]*~~~[\s\S]*?^[ \t]*~~~)/m)
    .map((part, i) => (i % 2 === 1 ? part : withoutProseComments(part)))
    .join("");
}

function withoutProseComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      i = end === -1 ? text.length : end + 3;
    } else if (text[i] === "`") {
      // A code span closes on a run of the same number of backticks (``a ` b``).
      let run = 1;
      while (text[i + run] === "`") run += 1;
      const fence = "`".repeat(run);
      let end = text.indexOf(fence, i + run);
      while (end !== -1 && text[end + run] === "`") end = text.indexOf(fence, end + run + 1);
      const close = end === -1 ? i + run : end + run;
      out += text.slice(i, close);
      i = close;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}
