/** A docs page as shown: its frontmatter and HTML comments are for the docs
 *  build only, and rendered as text before ("--- title: …", "<!-- Generated …").
 *  A comment inside a code fence or `code` is an example, and stays. */
export function withoutBuildOnly(md: string): string {
  const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  // Fenced blocks and inline code are kept as written; comments go elsewhere.
  return body
    .split(/(^```[\s\S]*?^```|^~~~[\s\S]*?^~~~|`[^`\n]*`)/m)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/<!--[\s\S]*?-->/g, "")))
    .join("");
}
