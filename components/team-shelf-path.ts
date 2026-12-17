import type { LibraryKind } from "@/lib/library";

export const TEAM_SHELF_PATHS = {
  tools: "/v1/tools",
  hooks: "/v1/hooks",
  memory: "/v1/memory",
  knowledge: "/v1/knowledge",
  skills: "/v1/team/skills",
} satisfies Record<LibraryKind, string>;

export function teamShelfPath(kind: string) {
  if (!Object.hasOwn(TEAM_SHELF_PATHS, kind)) throw new Error(`Unknown team shelf: ${kind}`);
  return TEAM_SHELF_PATHS[kind as LibraryKind];
}
