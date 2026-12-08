// GitHub's webhook for the brand's App (FOL-767). Public: what lets a
// delivery in is its signature (X-Hub-Signature-256, HMAC-SHA256 of the raw
// body under the App's webhook secret, compared in constant time). Each
// brand's App has its own secret; the one that verifies says which App.
//
// Each delivery is taken once (X-GitHub-Delivery): a redelivery, or a
// captured one sent again, is answered 200 and does nothing. One that fails
// half way is forgotten again, so GitHub's redelivery acts.
//
//   installation deleted          → the team's connection goes, its projects unlinked
//   installation suspend/unsuspend → the connection is marked, calls stop / resume
//   push, pull_request, others    → recorded (event, repository, ref, commit) for deploy on push (FOL-56)

import { NextRequest, NextResponse } from "next/server";
import { opsLog } from "@/lib/ops-log";
import { refuse } from "@/server/api";
import { audit } from "@/server/audit";
import { BRANDS } from "@/platform/team-brand";
import { findGithubInstallation, forgetRepoDelivery, recordRepoDelivery, removeGithubInstallation, setGithubInstallationSuspended } from "@/platform/repo-connections";
import { clearLinksOfConnection } from "@/platform/repo-links";
import { githubApp, githubSignatureOk } from "@/server/repo-connect";

/** GitHub caps a payload at 25 MB; nothing we act on comes near 2. */
const MAX_BODY = 2 * 1024 * 1024;

/** The body, or null past `max` bytes (stops reading there). */
async function bounded(req: NextRequest, max: number): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

export async function POST(req: NextRequest) {
  const length = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(length) || length > MAX_BODY) return refuse("too large", 413);
  // Read at most MAX_BODY, whatever the header said (or did not).
  const raw = await bounded(req, MAX_BODY);
  if (!raw) return refuse("too large", 413);
  const signature = req.headers.get("x-hub-signature-256");
  const brand = BRANDS.find((b) => {
    const app = githubApp(b);
    return app !== null && githubSignatureOk(app.webhookSecret, raw, signature);
  });
  if (!brand) return refuse("signature does not verify", 401);
  const event = req.headers.get("x-github-event") ?? "";
  const delivery = req.headers.get("x-github-delivery") ?? "";
  if (!/^[a-z_]{1,64}$/.test(event) || !/^[A-Za-z0-9-]{1,100}$/.test(delivery)) return refuse("not a GitHub delivery", 400);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
  } catch {
    return refuse("not JSON", 400);
  }
  if (event === "ping") return NextResponse.json({ ok: true });
  let key: string | null = null;
  try {
    const installation = body.installation as { id?: unknown } | undefined;
    const installationId = typeof installation?.id === "number" || typeof installation?.id === "string" ? String(installation.id) : null;
    const conn = installationId ? await findGithubInstallation(brand, installationId) : null;
    const repository = body.repository as { full_name?: unknown } | undefined;
    const pr = body.pull_request as { head?: { ref?: unknown; sha?: unknown } } | undefined;
    const action = str(body.action);
    key = `github:${brand}:${delivery}`;
    const first = await recordRepoDelivery({
      key,
      tenant: conn?.tenant ?? null,
      connectionId: conn?.id ?? null,
      event,
      action,
      repo: str(repository?.full_name),
      ref: event === "pull_request" ? str(pr?.head?.ref) : str(body.ref),
      sha: event === "pull_request" ? str(pr?.head?.sha) : str(body.after),
    });
    if (!first) return NextResponse.json({ ok: true, duplicate: true });
    if (event === "installation" && installationId && conn) {
      if (action === "deleted") {
        const gone = await removeGithubInstallation(brand, installationId);
        if (gone) {
          const unlinked = clearLinksOfConnection(gone.tenant, gone.id);
          await audit("repo.installation_removed", { actor: "github", tenant: gone.tenant, subject: gone.id, detail: { installation: installationId, account: gone.account, unlinked } });
        }
      } else if (action === "suspend" || action === "unsuspend") {
        await setGithubInstallationSuspended(brand, installationId, action === "suspend");
      }
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    opsLog("error", "repo.webhook_failed", { event, brand, error: (err as Error).message });
    // Not taken after all: GitHub's redelivery of it must act, not be told "duplicate".
    if (key) await forgetRepoDelivery(key).catch(() => undefined);
    return refuse("could not take this delivery", 500);
  }
}
