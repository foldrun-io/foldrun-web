import { readAgentsMdKeys } from "@/lib/agents-md";
import { documentMetadata, resolveOwner } from "@/lib/document-header";
import { schemaKindOf } from "@/lib/frontmatter-fields";
import matter, { configMatter } from "@/lib/matter";
import { readSkillFront } from "@/lib/skill-fields";
import { accountDir, workspaceDir } from "@/lib/store";

/** The common header shown by the project and team file views. */
export function documentDisplay(tenant: string, workspace: string | undefined, file: string, content: string | null) {
  const kind = schemaKindOf(file);
  if (!kind || content === null) return undefined;
  try {
    const read = kind === "skill" ? readSkillFront : kind === "agent" || kind === "flow" || kind === "agents-md" ? configMatter : matter;
    const { data } = read(content);
    const projectOwner = workspace && kind !== "agents-md" ? readAgentsMdKeys(workspaceDir(tenant, workspace)).owner : undefined;
    const teamOwner = workspace || kind !== "agents-md" ? readAgentsMdKeys(accountDir(tenant)).owner : undefined;
    return {
      owner: resolveOwner(data.owner, projectOwner, teamOwner).owner,
      ...documentMetadata(data.metadata),
    };
  } catch {
    return undefined; // Unreadable YAML still opens as source.
  }
}
