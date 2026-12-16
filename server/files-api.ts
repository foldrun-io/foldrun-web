// `/v1/files` in Anthropic's shape, over the project's storage (core
// src/api-files.ts; plan foldrun-infra docs/anthropic-api-plan.md, F1).
//
// Anthropic's routes name no workspace: the credential's own is used, and
// `anthropic-workspace-id` picks one for a credential that reaches several.
// Ours the same, with a project for the workspace: the header names it by
// its name; without it, the key's own project when it is scoped to exactly
// one, else a 400 that names the header.

import type { NextRequest } from "next/server";
import { ApiError, assertWorkspaceScope } from "@/server/api";
import type { Actor } from "@/server/auth";
import { freshenProject } from "@/server/fresh";
import { requireWorkspace } from "@/lib/storage";

/** Anthropic's header for "which workspace": here, which project. */
export const PROJECT_HEADER = "anthropic-workspace-id";

export async function projectOfRequest(req: NextRequest, tenant: string, actor: Actor): Promise<string> {
  const asked = req.headers.get(PROJECT_HEADER)?.trim();
  // Scope before anything is read for it: a key held to other projects
  // learns nothing about which names this team has, and brings none level.
  const project = asked || (actor.workspaces !== null && actor.workspaces.length === 1 ? actor.workspaces[0] : null);
  if (!project) {
    // No guess from the team's list, even when it holds one project: on a
    // mirrored install this pod's list may lag one made on another, and a
    // guess from it would put the file in the wrong project (Codex review).
    throw new ApiError(`name the project with the ${PROJECT_HEADER} header (its name): this key reaches ${actor.workspaces === null ? "every project of the team" : `${actor.workspaces.length} projects`}`, 400);
  }
  assertWorkspaceScope(actor, project);
  await freshenProject(tenant, project);
  requireWorkspace(tenant, project);
  return project;
}

/** Anthropic's not-found sentence for a file. */
export function fileNotFound(id: string): ApiError {
  return new ApiError(`File \`${id.slice(0, 80)}\` not found.`, 404);
}
