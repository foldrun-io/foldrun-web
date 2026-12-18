// What the /v1/webhooks routes share (FOL-683): who may call them, and a
// subscription as the API shows it — with its endpoint's state.

import type { NextRequest } from "next/server";
import { listWorkspaces } from "@/lib/store";
import { ApiError, requireAccountWide } from "./api.ts";
import type { Actor } from "./auth.ts";
import { endpointState, subscriptionKey, urlHash } from "@/platform/webhook-deliveries";
import type { Subscription } from "@/platform/webhook-subscriptions";

/**
 * An admin over every workspace. A subscription hears events from every
 * workspace (or the ones it names), its log holds their run summaries, and
 * its url is a destination for all of them: a member or key limited to some
 * workspaces may neither read nor change one (requireAccountWide), and a
 * viewer or editor may not either — it is the account's wiring, like keys.
 */
export async function requireWebhookAdmin(req: NextRequest) {
  const got = await requireAccountWide(req, "project:manage");
  refuseReadOnlyView(got.actor);
  return got;
}

/** A read-only view (support looking at the account) reads as an owner but
 *  sees no subscription: a receiver URL may carry its own token, and a
 *  delivery its destination and a run's summary (Codex review). */
/**
 * A filter names projects that exist: a name kept for a project not made
 * yet would hear whatever project is made under it later, by whoever makes
 * it (Codex review). Renames and deletes keep the lists true after.
 */
export function refuseUnknownWorkspaces(tenant: string, body: Record<string, unknown> | null): void {
  const names = Array.isArray(body?.workspaces) ? (body.workspaces as string[]) : [];
  // The account's list, not a path test: a single-project install resolves
  // every name to its one folder (Codex review).
  const have = new Set(listWorkspaces(tenant).map((w) => w.name));
  const missing = names.filter((w) => !have.has(w));
  if (missing.length) throw new ApiError(`no project named ${missing.join(", ")} in this organization`, 400);
}

/** Test sends per subscription per hour (a new test or one sent again), as notify/test holds a workspace's. */
export const TESTS_PER_HOUR = 10;

export function refuseReadOnlyView(actor: Pick<Actor, "readOnly">): void {
  if (actor.readOnly) throw new ApiError("a read-only view does not see the organization's webhook subscriptions: their urls may carry tokens", 403);
}

/** After a write that committed (a rotated secret is the only copy): the
 *  endpoint's state if it can be read, a fresh one if not — never a 500
 *  that loses what was just made (Codex review). */
export async function withEndpointAfterWrite(tenant: string, s: Subscription) {
  try {
    return await withEndpoint(tenant, s);
  } catch {
    return { ...s, endpoint: { failingSince: null, lastSuccessAt: null, lastFailureAt: null, disabledAt: null, disabledReason: null } };
  }
}

/** A subscription and whether foldrun switched its url off after days of failures. */
export async function withEndpoint(tenant: string, s: Subscription) {
  const e = await endpointState(tenant, subscriptionKey(s.id));
  // A state kept for an earlier url is not this url's: currentEndpoint
  // reads it the same way. The hash is not shown.
  const same = e && e.urlHash === urlHash(s.url);
  const { urlHash: _h, ...shown } = same && e ? e : { urlHash: "", failingSince: null, lastSuccessAt: null, lastFailureAt: null, disabledAt: null, disabledReason: null };
  return { ...s, endpoint: shown };
}
