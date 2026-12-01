// What an agent may do, as chips and as one line (FOL-608). A `tools:` entry
// is shown as the titles of the tools it grants; the entry as the file wrote
// it (`[[read]]`, `web`, `bash: ask`) is the hover, and what the list's search
// reads. A linked entry is the author's own file and is not expanded.

import { $t } from "@/i18n";
import { grantView, namedTitle, HUE_TEXT, type GrantEntry } from "@/components/tool-title";
import { Chip } from "@foldrun/ui/react/page";
import { Tooltip } from "@foldrun/ui/react/tooltip";

/** The chips of the agent page's "What it may do". */
export function AgentToolChips({ entries, apis, consults, subagents }: { entries: GrantEntry[]; apis: string[]; consults: string[]; subagents: string[] }) {
  return (
    <>
      {entries.length ? (
        entries.map((g, i) => {
          const v = grantView(g);
          return (
            <Tooltip key={`${i}-${v.hover}`} label={v.hover}>
              <Chip><span className={HUE_TEXT[v.hue]}>{v.title}</span></Chip>
            </Tooltip>
          );
        })
      ) : (
        <Chip>{$t("workspace.agents-agent-page.noTools")}</Chip>
      )}
      {apis.map((a) => <Chip key={a} tone="info">{namedTitle("call", a)}</Chip>)}
      {consults.map((c) => <Chip key={c} tone="info">{namedTitle("consult", c)}</Chip>)}
      {subagents.map((c) => <Chip key={`sub-${c}`} tone="info">{namedTitle("delegate", c)}</Chip>)}
    </>
  );
}

/** The list's one line: each entry as its titles, entries ", "-joined; hover is the entries as written. */
export function agentToolsLine(entries: GrantEntry[]): { text: string; hover: string } {
  const views = entries.map(grantView);
  return { text: views.map((v) => v.title).join(", "), hover: views.map((v) => v.hover).join(", ") };
}

/** The list's tools cell and card line. */
export function AgentToolsLine({ entries }: { entries: GrantEntry[] }) {
  if (!entries.length) return <span>{$t("workspace.agents-page.noTools")}</span>;
  const l = agentToolsLine(entries);
  return (
    <Tooltip label={l.hover}>
      <span>{l.text}</span>
    </Tooltip>
  );
}
