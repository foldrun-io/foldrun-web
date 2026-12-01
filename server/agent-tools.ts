// An agent's `tools:` entries as its file writes them: each name with its
// `[[link]]` flag and mode kept, which AgentInfo.tools (names only) drops. A
// linked `[[read]]` is the author's own file, not the built-in grant, and the
// agent pages must not describe it as one (FOL-608).

import fs from "node:fs";
import path from "node:path";
import { workspaceDir } from "@/lib/store";
import { configMatter } from "@/lib/matter";
import { refList } from "@/lib/refs";
import type { GrantEntry } from "@/components/tool-title";

/** The entries of `tools:` in agents/<agent>/agent.md; `fallback` (the names) when the file cannot be read. */
export function agentToolEntries(tenant: string, workspace: string, agent: string, fallback: string[]): GrantEntry[] {
  try {
    const file = path.join(workspaceDir(tenant, workspace), "agents", agent, "agent.md");
    const data = configMatter(fs.readFileSync(file, "utf8")).data as { tools?: unknown };
    return refList(data.tools).map((r) => ({ name: r.name, linked: r.linked, mode: r.mode }));
  } catch {
    return fallback.map((name) => ({ name, linked: false }));
  }
}
