// `/v1/files` in Anthropic's shape, over the project's storage (core
// src/api-files.ts; plan foldrun-infra docs/anthropic-api-plan.md, F1).
//
// Anthropic's routes name no workspace: the credential's own is used, and
// `anthropic-workspace-id` picks one for a credential that reaches several.
// Ours the same, with a project for the workspace: the header names it by
// its name; without it, the key's own project when it is scoped to exactly
// one, else a 400 that names the header.

import type { NextRequest } from "next/server";
import { fileProject, PROJECT_HEADER } from "@/platform/file-project";
import type { Actor } from "@/server/auth";
import { freshenProject } from "@/server/fresh";
import { requireWorkspace } from "@/lib/storage";

export { fileNotFound, PROJECT_HEADER } from "@/platform/file-project";

export async function projectOfRequest(req: NextRequest, tenant: string, actor: Actor): Promise<string> {
  const project = fileProject(actor.workspaces, req.headers.get(PROJECT_HEADER));
  await freshenProject(tenant, project, !["GET", "HEAD", "OPTIONS"].includes(req.method));
  requireWorkspace(tenant, project);
  return project;
}
