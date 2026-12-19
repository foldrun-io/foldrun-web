import { freshenProject } from "@/server/fresh";
import { sourceLinkGraph } from "@/lib/source-links";
import { listWorkspaceNames, workspaceDir } from "@/lib/store";
import { libraryDir } from "@/lib/library";

export function projectSourceLinks(tenant: string, workspace: string, file: string, shared: boolean) {
  return sourceLinkGraph([
    { dir: workspaceDir(tenant, workspace), prefix: "" },
    ...(shared ? [{ dir: libraryDir(tenant), library: true, prefix: "library/" }] : []),
  ]).get(file);
}

export async function librarySourceLinks(tenant: string, file: string) {
  const projects = [];
  for (const name of listWorkspaceNames(tenant)) {
    try {
      await freshenProject(tenant, name);
    } catch (err) {
      if ((err as { status?: number }).status === 404) continue;
      throw err;
    }
    projects.push({ dir: workspaceDir(tenant, name), prefix: `projects/${name}/` });
  }
  return sourceLinkGraph([
    { dir: libraryDir(tenant), library: true, prefix: "" },
    ...projects,
  ]).get(file);
}
