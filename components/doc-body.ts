/** A docs page as shown: its frontmatter and HTML comments are for the docs
 *  build only, and rendered as text before ("--- title: …", "<!-- Generated …"). */
export function withoutBuildOnly(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").replace(/<!--[\s\S]*?-->/g, "");
}
