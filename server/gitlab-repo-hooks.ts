import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { hooksForConnection, hookById, forgetHook, saveHook } from "@/platform/repo-push";
import { databaseEnabled, withNamedLock } from "@/platform/db";
import { openFor, sealFor, getRepoConnection, type RepoConnection } from "@/platform/repo-connections";
import { readRepoLink } from "@/platform/repo-links";
import { listWorkspaceNames } from "@/lib/store";
import { gitlabTokenFor } from "./repo-connect";
import { configuredBrandApi, installOrigin, apiOrigin, cloudagentOrigin } from "./auth-flows";
import { call } from "./sign-in-providers";

export function withRepoChanges<T>(tenant: string, work: () => Promise<T>) {
  return databaseEnabled() ? withNamedLock("repo-links:" + tenant, work) : work();
}
// When GitLab created a hook but its response was lost, recover its provider
// ID by the registration ID in the callback. Never create a second copy.
async function findRegisteredHook(base: string, headers: HeadersInit, id: string): Promise<string | null> {
  for (let page = 1; ; page++) {
    const listed = await call(`${base}?per_page=100&page=${page}`, { headers });
    if (listed.status !== 200 || !Array.isArray(listed.body)) throw Object.assign(new Error("Could not list GitLab webhooks"), { status: 502 });
    for (const hook of listed.body) {
      if (typeof hook.url !== "string" || typeof hook.id !== "number") continue;
      const callback = URL.parse(hook.url);
      if (callback?.pathname === "/v1/repos/webhooks/gitlab" && callback.searchParams.get("hook") === id) return String(hook.id);
    }
    if (listed.body.length < 100) return null;
  }
}

export async function ensureGitlabHook(conn: RepoConnection, repoId: string, req: NextRequest) {
  await withNamedLock("gitlab-hooks:" + conn.id, async () => {
    const existing = (await hooksForConnection(conn.id)).find(h => h.repoId === repoId);
    const { app, token } = await gitlabTokenFor(conn, req);
    const base = `${app.base}/api/v4/projects/${repoId}/hooks`;
    const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
    // A secret-bearing provider callback must always point to a configured host.
    const origin = conn.brand === "cloudagent" ? configuredBrandApi(conn.brand) ?? cloudagentOrigin() : apiOrigin() ?? installOrigin();
    if (!origin || new URL(origin).protocol !== "https:") throw Object.assign(new Error("Configure a public HTTPS API address for GitLab push deploys"), { status: 409 });
    const id = existing?.id ?? crypto.randomUUID();
    const secret = existing ? openFor<string>(conn.tenant, id, existing.sealed) : crypto.randomBytes(32).toString("base64url");
    const sealed = existing?.sealed ?? sealFor(conn.tenant, id, secret);
    const url = `${origin}/v1/repos/webhooks/gitlab?hook=${id}`;
    const body = JSON.stringify({ url, token: secret, push_events: true, enable_ssl_verification: true });
    // Persist the callback ID and sealed secret before asking GitLab to act.
    if (!existing) await saveHook({ id, sealed, tenant: conn.tenant, connectionId: conn.id, repoId, hookId: "" });
    const registered = existing && (existing.hookId || await findRegisteredHook(base, headers, id));
    if (registered) {
      const repaired = await call(base + "/" + registered, { method: "PUT", headers, body });
      if (repaired.status === 200) {
        if (registered !== existing?.hookId) await saveHook({ id, sealed, tenant: conn.tenant, connectionId: conn.id, repoId, hookId: registered });
        return;
      }
      if (repaired.status !== 404) throw Object.assign(new Error("Could not update the GitLab webhook"), { status: 502 });
      await saveHook({ id, sealed, tenant: conn.tenant, connectionId: conn.id, repoId, hookId: "" });
    }
    const made = await call(base, { method: "POST", headers, body });
    if (made.status !== 201 || typeof made.body.id !== "number") throw Object.assign(new Error("GitLab refused webhook registration. Check repository permissions."), { status: 409 });
    const hookId = String(made.body.id);
    await saveHook({ id, sealed, tenant: conn.tenant, connectionId: conn.id, repoId, hookId });

  });
}

export async function removeGitlabHooks(tenant: string, connectionId: string, req: NextRequest, disconnect = false, exceptProject?: string) {
  if (!databaseEnabled()) return;
  const conn = await getRepoConnection(tenant, connectionId);
  if (!conn || conn.provider !== "gitlab") return;
  await withNamedLock("gitlab-hooks:" + conn.id, async () => {
    const rows = await hooksForConnection(conn.id);
    const linked = disconnect ? [] : listWorkspaceNames(tenant).filter(name => name !== exceptProject).map(w => readRepoLink(tenant, w)).filter(l => l?.connectionId === conn.id);
    for (const row of rows) {
      if (exceptProject && row.repoId !== readRepoLink(tenant, exceptProject)?.repoId) continue;
      if (linked.some(l => l?.repoId === row.repoId)) continue;
      const { app, token } = await gitlabTokenFor(conn, req);
      const base = `${app.base}/api/v4/projects/${row.repoId}/hooks`;
      const headers = { authorization: "Bearer " + token };
      const hookId = row.hookId || await findRegisteredHook(base, headers, row.id);
      if (hookId) {
        const { status } = await call(base + "/" + hookId, { method: "DELETE", headers });
        if (status !== 404 && (status < 200 || status >= 300)) throw Object.assign(new Error("GitLab could not remove the repository webhook"), { status: 502 });
      }
      await forgetHook(row.id);
    }
  });
}

export async function verifyGitlabHook(id: string, value: string) {
  if (!databaseEnabled() || !/^[a-f0-9-]{36}$/.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const row = await hookById(id);
  if (!row) return null;
  const stored = Buffer.from(openFor<string>(row.tenant, id, row.sealed));
  return stored.length === value.length && crypto.timingSafeEqual(stored, Buffer.from(value)) ? row : null;
}
