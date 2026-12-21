// The tools every agent can be granted by name with nothing to install
// (owner, 4 Dec 2026: "the built-in tools are listed nowhere"). The list is
// core's (completions.ts BUILT_IN_TOOLS, the editor's own), the words are
// the message files', and "Granted to" reads each agent's tools: as written.

import { $t, localized } from "@/i18n";
import { DataTable, type DataRow } from "@foldrun/ui/react/table";
import { BUILT_IN_TOOLS } from "@/lib/completions";
import { RETIRED_TOOLS } from "@/lib/tool-names";

const ABOUT = localized(() => ({
  read: $t("components.builtin-tools.about.read"),
  write: $t("components.builtin-tools.about.write"),
  code: $t("components.builtin-tools.about.code"),
  web: $t("components.builtin-tools.about.web"),
  docs: $t("components.builtin-tools.about.docs"),
  video: $t("components.builtin-tools.about.video"),
  ask: $t("components.builtin-tools.about.ask"),
  peers: $t("components.builtin-tools.about.peers"),
  symbols: $t("components.builtin-tools.about.symbols"),
  text: $t("components.builtin-tools.about.text"),
  generate: $t("components.builtin-tools.about.generate"),
  install: $t("components.builtin-tools.about.install"),
  search: $t("components.builtin-tools.about.search"),
  history: $t("components.builtin-tools.about.history"),
  desks: $t("components.builtin-tools.about.desks"),
  debate: $t("components.builtin-tools.about.debate"),
  review: $t("components.builtin-tools.about.review"),
}) as Record<string, string>);

/** A built-in tool's one line, by its grant. */
export function builtInLine(grant: string): string {
  return ABOUT[grant] ?? "";
}

export function BuiltInTools({ agents }: { agents: { name: string; tools: string[]; builtinTools?: string[]; linkedTools?: string[] }[] }) {
  const rows: DataRow[] = BUILT_IN_TOOLS.map((grant) => {
    // Only a bare name that grants ([[bash]] is the agent's own tool, {code:
    // ask} asks first); a retired name (files, bash) grants its successor.
    const names = [grant, ...Object.entries(RETIRED_TOOLS).filter(([, now]) => now === grant).map(([old]) => old)];
    // web, docs and video are tool files (the gallery's unless the team has
    // its own), so [[docs]] reaches the same tool as docs; {docs: ask} asks first.
    const fileTool = grant === "web" || grant === "docs" || grant === "video";
    const by = agents.filter((a) => [...(a.builtinTools ?? a.tools), ...(fileTool ? (a.linkedTools ?? []) : [])].some((t) => names.includes(t))).map((a) => a.name);
    return {
      key: grant,
      cells: [
        <div key="n" className="min-w-0">
          <code className="font-mono text-sm text-fg">{grant}</code>
          <p className="mt-0.5 text-xs text-fg-muted">{builtInLine(grant)}</p>
        </div>,
        // install is every agent's unless disallowedTools takes it away.
        grant === "install" ? <span key="u">{$t("components.builtin-tools.everyAgent")}</span>
        : by.length ? <span key="u">{by.join(", ")}</span>
        : <span key="u" className="text-fg-subtle">{$t("components.builtin-tools.noAgentYet")}</span>,
      ],
    };
  });
  return (
    <section className="mt-10">
      <h2 className="text-base font-semibold text-fg">{$t("components.builtin-tools.title")}</h2>
      <p className="mb-4 mt-1 text-sm text-fg-muted">{$t("components.builtin-tools.blurb")}</p>
      <DataTable columns={[{ label: $t("components.builtin-tools.tool") }, { label: $t("components.builtin-tools.grantedTo"), width: "w-56" }]} rows={rows} />
    </section>
  );
}
