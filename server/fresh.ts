// Read-your-writes across pods (14 Nov 2026).
//
// With revisions.mirror on, each web and worker pod keeps its own copy of the
// workspace folders, brought level with the heads every few seconds
// (FOLDRUN_MIRROR_POLL_MS). A workspace made through one web pod answered 404
// on the other until that poll came round, and a deleted one stayed listed
// for ~10 s (cloudhost's lab Agent: create, then PUT a secret at once). So a
// request first brings what it names level with the heads:
//
//   /v1/projects/<ws>/…, or ?workspace=<ws>    that workspace
//   /v1/projects (list, create)                 the account's workspaces
//   team shelf routes, /v1/organization/agents-md          the account shelf (@library)
//   /v1/files…                                    its project, once resolved (freshenProject)
//
// One indexed read of the heads when nothing moved; a sync only when it did.
// Bounded: past FRESH_MS the request is answered from the copy it has, and a
// failure is logged by the sync, never thrown — freshness must not become an
// outage. Off (mirror off, a laptop, self-host on one disk): nothing happens.

import type { NextRequest } from "next/server";
import { mirrorOn } from "@/lib/mirror-base";
import { syncFromHeads, syncTenantFromHeads } from "@/lib/workspace-revisions";

const FRESH_MS = 2_000;
const WS = /^\/v1\/projects\/([^/]+)/;

/** What a request names, for the sync: a workspace, the account, the shelf, or nothing. */
export function freshTarget(pathname: string, workspaceParam: string | null): { workspace: string } | { account: true } | null {
  // The Files and Skills APIs settle the project after the caller is known and its
  // scope checked (server/files-api.ts calls freshenProject), never from a
  // raw header before (Codex review).
  if (/^\/v1\/(files|skills|inbound)(?:\/|$)/.test(pathname)) return null;
  const m = pathname.match(WS);
  if (m) return { workspace: decodeURIComponent(m[1]) };
  if (workspaceParam) return { workspace: workspaceParam };
  if (pathname === "/v1/projects") return { account: true };
  if (/^\/v1\/organization\/(knowledge|tools|hooks|memory|skills|gallery)(?:\/|$)/.test(pathname) || pathname === "/v1/organization/agents-md") return { workspace: "@library" };
  return null;
}

export async function freshen(req: NextRequest, tenant: string): Promise<void> {
  if (!mirrorOn()) return;
  const t = freshTarget(req.nextUrl.pathname, req.nextUrl.searchParams.get("workspace"));
  if (!t) return;
  await bounded("account" in t ? syncTenantFromHeads(tenant) : syncFromHeads(tenant, t.workspace));
}

/** One project brought level, for a route that settles which only after the
 *  caller is known (the Files API). */
export async function freshenProject(tenant: string, workspace: string): Promise<void> {
  if (!mirrorOn()) return;
  await bounded(syncFromHeads(tenant, workspace));
}

async function bounded(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FRESH_MS);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}
