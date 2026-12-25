// What people did.
//
// The runs directory already records what AGENTS did, in detail, forever. What
// was nowhere is the other half: who signed in, who ended a session, who
// changed a password, who minted a key. That is the half an auditor asks for,
// and the half you want on the day something is wrong.
//
// Best-effort by design: a failure here must never fail the action it was
// describing. Refusing a login because the audit insert failed would turn an
// observability outage into an authentication outage.

import { opsError } from "@/lib/ops-log.ts";
import fs from "node:fs";
import path from "node:path";
import { orm, auditLog, and, desc, eq, gte, lt, lte, sql } from "@/platform/orm";
import { dataRoot } from "@/lib/paths.ts";

export type AuditAction =
  | "project_move.requested"
  | "project_move.decision"
  | "login"
  // An AI app connected to /v1/mcp over OAuth, or its connection was
  // revoked — by a person, or because a refresh token was used twice.
  | "mcp.connected"
  | "mcp.revoked"
  // FOL-682: an OAuth app connected to the REST API (its grant made at the
  // code exchange), or its connection ended — by a person, its own revocation
  // request, a refresh token or code used twice, or its person leaving.
  | "app.connected"
  | "app.revoked"
  // The kill switch: a person or key paused or resumed runs (server/pause.ts).
  | "organization.paused"
  // In/Out S3: a run.before hook (on: run.before) refused a new run at a door, or failed (server/start-hooks.ts).
  | "run.start_refused"
  // The account's own AGENTS.md written whole (PUT /v1/organization/agents-md).
  | "organization.agents_md_set"
  // FOL-168: an end customer blocked or unblocked; the customer limits changed.
  | "customer.blocked"
  | "customer.unblocked"
  | "customer.tracked_added"
  | "customer.forgotten"
  | "customer.limits"
  // FOL-683: an account webhook subscription made, changed (its secret
  // rotated), or deleted (app/v1/webhooks).
  | "webhook.created"
  | "webhook.updated"
  | "webhook.deleted"
  | "apikey.require_customer"
  // A support case opened, closed or opened again by a member (app/v1/support-cases).
  | "case.opened"
  | "case.closed"
  | "case.reopened"
  | "organization.resumed"
  // The account joined or left the beta (app/v1/organization/beta).
  | "organization.beta_joined"
  | "organization.beta_left"
  | "project.paused"
  | "project.resumed"
  | "login.refused"
  // Every caller together reached the quarter hour's wrong-password ceiling
  // for one account; the person was mailed (30 Oct 2026).
  | "login.throttled"
  | "logout"
  | "session.revoked"
  | "password.changed"
  | "password.reset_requested"
  | "password.reset"
  | "organization.provisional-revoked"
  | "email.verified"
  | "email.changed"
  // A move to a new address asked for; it happens when that inbox clicks.
  | "email.change_requested"
  | "mfa.enabled"
  | "mfa.disabled"
  | "mfa.refused"
  // Ten wrong six-digit codes in a row: six-digit codes paused for the day.
  | "mfa.locked"
  // A GitHub or GitLab sign-in linked to a login (FOL-539): the provider, its id and login name.
  | "identity.linked"
  | "identity.unlinked"
  // A passkey added or removed by its person (FOL-766): its id and name, never its key.
  | "passkey.added"
  | "passkey.removed"
  // Repo connect (FOL-767): a team's GitHub App installation or GitLab
  // authorisation, made or removed; a project linked to a repository and
  // branch, or unlinked; GitHub telling us the App was uninstalled.
  | "repo.connected"
  | "repo.disconnected"
  | "repo.deploy_requested"
  | "repo.linked"
  | "repo.unlinked"
  | "repo.installation_removed"
  // A mobile number proved by an SMS code, or forgotten (FOL-531): masked, never the whole number.
  | "phone.added"
  | "phone.removed"
  | "organization.created"
  | "timezone.changed"
  | "apikey.created"
  | "apikey.revoked"
  | "apikey.deleted"
  | "member.invited"
  // An invite taken back before it was used: by a person, by a newer
  // invite to the same address, or because its maker or addressee left
  // the team or was narrowed (29 Oct 2026).
  | "member.invite_revoked"
  | "member.invite_declined"
  | "member.invite_expired"
  | "member.invite_resent"
  | "member.invite_link_copied"
  | "member.joined"
  // Keys over their whole life: minted, rotated (the new one's id is the
  // subject, the old one's in detail), revoked by a person.
  | "apikey.rotated"
  // In/Out S2 (FOL-787): a project's service account made, renamed, disabled or deleted (its keys revoked with it).
  | "service-account.created"
  | "service-account.updated"
  | "service-account.disabled"
  | "service-account.deleted"
  // A gateway key's model map changed (which model each Claude Code tier
  // runs on): the new map in detail.
  | "apikey.models"
  | "apikey.wallet_budget"
  // FOL-268: whether a key's model calls have images and PDFs read into text first.
  | "apikey.media_to_text"
  // The vault, by NAME only — a value never reaches this table.
  | "secret.set"
  | "secret.deleted"
  // Bound to sites, or unbound: where the egress proxy may send it.
  | "secret.sites"
  // An account secret limited to some workspaces, or opened to all again.
  | "secret.workspaces"
  // A device-code connection begun (RFC 8628); its grant lands as secret.set.
  | "oauth.device.started"
  | "model.key_set"
  | "model.key_removed"
  | "model.source_set"
  // What went live, and what went away.
  | "project.deployed"
  /** deploy.before refused a deploy (server/deploy-hooks.ts); what deploy.after said. */
  | "project.deploy_refused"
  | "project.deploy_hooks"
  | "project.deleted"
  // A package taken out, or brought in (export/import routes).
  | "project.exported"
  | "project.imported"
  // One skill brought in from elsewhere, reviewed and converted (server/skill-import.ts).
  | "skill.import"
  // A folder sent from someone's machine for a run to work on (snapshots).
  | "snapshot.saved"
  | "snapshot.deleted"
  // Support opened this account read-only, and the view ended. The customer
  // reads these in their own audit log: "support viewed your account".
  | "support.viewed"
  | "support.ended"
  | "member.role_changed"
  | "member.scope_changed"
  | "member.removed"
  | "owner.transferred"
  // The owner's own data and exit: a copy taken, a close asked for.
  | "organization.exported"
  | "organization.close_requested"
  // The platform operator's levers on a customer — mirrored here from the
  // operator's own durable file (platform/admin.ts), so an auditor's one query over
  // this table also sees what the platform did TO an account, not only what
  // the account's people did in it.
  | "operator.credit"
  | "operator.debit"
  | "operator.plan"
  | "operator.notes"
  | "operator.suspend"
  | "operator.restore"
  | "operator.reset_password"
  | "operator.reset_link"
  | "operator.account_created"
  | "operator.overdraft"
  | "operator.waive"
  | "operator.grant_plan"
  // Plans: what the customer asked for (here) and what Stripe then did
  // (mirrored from the platform's own audit as it lands).
  | "plan.change_requested"
  | "plan.change_pending"
  | "plan.cancel_requested"
  | "plan.resumed"
  | "plan.cycle"
  | "plan.past_due"
  | "billing.event"
  // Who the invoices are made out to, changed by the owner.
  | "billing.details"
  // A Stripe event re-processed by the platform's operator from the webhook log.
  | "billing.replay"
  // Credit bought in Toman at a partner storefront (foldrun.ir), credited
  // when the gateway verified the payment (partner-topups.ts).
  | "billing.partner_topup"
  | "plan.ended"
  // A workspace's source rolled back to a point in its history, and a
  // customer asking the operator for a restore from a nightly backup.
  | "project.restored"
  | "backup.restore_requested"
  // A flow published over A2A (FOL-112, 5 Nov 2026): an admin widened what
  // an agent behind it may reach, or accepted that one holds a secret while
  // it can run code (a2a: accept_risk). Editors are refused both.
  | "a2a.agent_widened"
  | "a2a.risk_accepted";

// Without a database the log is a file per account, appended a line at a
// time — the same shape the platform operator's own audit has kept without one
// (platform/admin.ts). An install that never had Postgres used to drop every
// entry on the floor, and so had no audit log at all.
const SAFE_TENANT = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const auditFile = (tenant: string) => path.join(dataRoot(), "audit", `${tenant}.jsonl`);

export async function audit(
  action: AuditAction,
  opts: { actor: string; tenant?: string | null; subject?: string | null; deliveryId?: string; detail?: Record<string, unknown> },
): Promise<void> {
  const q = orm();
  try {
    if (opts.deliveryId) opts.detail = { ...opts.detail, deliveryId: opts.deliveryId };
    if (!q) {
      if (!opts.tenant || !SAFE_TENANT.test(opts.tenant)) return;
      const file = auditFile(opts.tenant);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (opts.deliveryId && fs.existsSync(file) && fs.readFileSync(file, "utf8").split("\n").some(line => {
        try { return JSON.parse(line).detail?.deliveryId === opts.deliveryId; } catch { return false; }
      })) return;
      // O_APPEND: a whole line lands whole when two requests write at once.
      fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), actor: opts.actor, action, subject: opts.subject ?? null, detail: opts.detail ?? {} }) + "\n", { mode: 0o600, flush: !!opts.deliveryId });
      return;
    }
    if (opts.deliveryId && opts.tenant && (await q.select({ id: auditLog.id }).from(auditLog).where(and(
      eq(auditLog.tenant, opts.tenant), eq(auditLog.action, action), sql`${auditLog.detail}->>'deliveryId' = ${opts.deliveryId}`,
    )).limit(1)).length) return;
    await q.insert(auditLog).values({ tenant: opts.tenant ?? null, actor: opts.actor, action, subject: opts.subject ?? null, detail: opts.detail ?? {} });
  } catch (err) {
    if (opts.deliveryId) throw err;
    opsError("audit.not_recorded", err, { op: action.replace(/\W+/g, "_").toLowerCase() });
  }
}

export interface AuditEntry {
  /** Opaque, stable, increasing: what `cursor` takes. */
  id: string;
  at: string;
  actor: string;
  action: string;
  subject: string | null;
  detail: Record<string, unknown>;
}

export interface AuditQuery {
  legacyActions?: boolean;
  /** Pinned before Foldrun-Version 2026-12-29: `secret.projects` reads as
   *  the `secret.workspaces` it is stored as. */
  legacyProjectActions?: boolean;
  tenant: string;
  since?: Date;
  until?: Date;
  /** An exact action (`apikey.created`) or a family (`apikey`, `apikey.*`). */
  action?: string;
  /** Who did it — an email, `key:<label>`, `support`. Exact. */
  actor?: string;
  /** Entries about one workspace (their detail names it). */
  workspace?: string;
  limit?: number;
  /** The `next` of the page before: entries strictly older than it. */
  cursor?: string;
}

/**
 * What a customer's own audit log does not show: the platform operator's levers
 * (`operator.*` — credits, internal notes, plan overrides), which are the
 * platform's record about the account rather than the account's record.
 * What support did IN the account is written to both, as `support.*`.
 */
const customerVisible = (action: string) => !action.startsWith("operator.");

const ACTION_PREFIXES = { account: "organization", team: "organization", workspace: "project" } as const;

/** Whole actions renamed with the request fields they record (Foldrun-Version
 *  2026-12-29): stored under the old name, shown under the new. */
const ACTION_RENAMES: Record<string, string> = { "secret.workspaces": "secret.projects" };
const ACTION_RENAMED_FROM: Record<string, string> = Object.fromEntries(Object.entries(ACTION_RENAMES).map(([from, to]) => [to, from]));

function publicAction(action: string, legacy = false, legacyProject = legacy): string {
  if (legacy) return (ACTION_RENAMED_FROM[action] ?? action).replace(/^organization\./, "account.").replace(/^project\./, "workspace.");
  if (legacyProject) return ACTION_RENAMED_FROM[action] ?? action;
  if (Object.hasOwn(ACTION_RENAMES, action)) return ACTION_RENAMES[action];
  const [prefix] = action.split(".", 1);
  return Object.hasOwn(ACTION_PREFIXES, prefix)
    ? ACTION_PREFIXES[prefix as keyof typeof ACTION_PREFIXES] + action.slice(prefix.length)
    : action;
}

function actionFamilies(action: string): string[] {
  const family = publicAction(action).replace(/\.\*$/, "");
  const [prefix] = family.split(".", 1);
  return [family, ...(Object.hasOwn(ACTION_RENAMED_FROM, family) ? [ACTION_RENAMED_FROM[family]] : []), ...Object.entries(ACTION_PREFIXES)
    .filter(([, current]) => current === prefix)
    .map(([old]) => old + family.slice(prefix.length))];
}

function matches(e: AuditEntry, f: AuditQuery): boolean {
  if (!customerVisible(e.action)) return false;
  const t = Date.parse(e.at);
  if (f.since && t < f.since.getTime()) return false;
  if (f.until && t > f.until.getTime()) return false;
  if (f.action) {
    const action = publicAction(e.action);
    const [family] = actionFamilies(f.action);
    if (action !== family && !action.startsWith(`${family}.`)) return false;
  }
  if (f.actor && e.actor !== f.actor) return false;
  if (f.workspace && e.detail?.workspace !== f.workspace) return false;
  return true;
}

/**
 * One account's audit log, newest first, a page at a time. Always one
 * account: the tenant is the caller's, decided by the route, and the query
 * cannot be widened past it.
 *
 * Retention: no plan sets one, so entries are kept for the life of the
 * account — they go when the account is deleted, and the `tenant.deleted`
 * entry for that stays on the platform's side.
 */
export async function queryAudit(f: AuditQuery): Promise<{ entries: AuditEntry[]; next: string | null }> {
  const limit = Math.max(1, Math.min(f.limit ?? 100, 1000));
  const q = orm();
  if (!q) {
    if (!SAFE_TENANT.test(f.tenant)) return { entries: [], next: null };
    let lines: string[];
    try {
      lines = fs.readFileSync(auditFile(f.tenant), "utf8").split("\n");
    } catch {
      return { entries: [], next: null };
    }
    // The id is the line's number: lines are only ever appended, so it is
    // stable and increasing, which is all a cursor needs.
    const start = f.cursor && /^\d+$/.test(f.cursor) ? Math.min(Number(f.cursor), lines.length) - 1 : lines.length - 1;
    const entries: AuditEntry[] = [];
    let i = start;
    for (; i >= 0 && entries.length < limit; i--) {
      if (!lines[i]) continue;
      let e: AuditEntry;
      try {
        e = { id: String(i), ...(JSON.parse(lines[i]) as Omit<AuditEntry, "id">) };
      } catch {
        continue; // a torn line from a crash mid-write is skipped, not fatal
      }
      if (matches(e, f)) entries.push({ ...e, action: publicAction(e.action, f.legacyActions, f.legacyActions || f.legacyProjectActions) });
    }
    const more = entries.length === limit && i >= 0;
    return { entries, next: more ? entries[entries.length - 1].id : null };
  }
  const where = [
    eq(auditLog.tenant, f.tenant),
    sql`${auditLog.action} NOT LIKE 'operator.%'`,
    // An account is read only in its own lifetime: with a database a name can
    // be given again, and what an earlier account of that name did — its end
    // customers' ids, who added or forgot them, everything else — is not the
    // new account's to read (plan limits slice 1b, Codex s1b d6 #3). The
    // operator's evidence stays in the table.
    // The lifetime starts after the last delete's audit entry and after the
    // end of that delete (its tracking mark, written once its people are
    // gone), so nothing the old account's people wrote while it ran is read
    // (Codex s1b d7 #2).
    sql`${auditLog.at} > GREATEST(
      COALESCE((SELECT max(d.at) FROM audit_log d WHERE d.tenant = ${f.tenant} AND d.action = 'tenant.deleted'), '-infinity'::timestamptz),
      COALESCE((SELECT (m.data->>'at')::timestamptz FROM customer_tracking m WHERE m.key = ${"deleted:" + f.tenant}), '-infinity'::timestamptz))`,
  ];
  if (f.since) where.push(gte(auditLog.at, f.since));
  if (f.until) where.push(lte(auditLog.at, f.until));
  if (f.action) {
    const conditions = actionFamilies(f.action).map((family) =>
      sql`(${auditLog.action} = ${family} OR ${auditLog.action} LIKE ${family.replace(/[%_\\]/g, "\\$&") + ".%"})`);
    where.push(sql`(${sql.join(conditions, sql` OR `)})`);
  }
  if (f.actor) where.push(eq(auditLog.actor, f.actor));
  if (f.workspace) where.push(sql`${auditLog.detail}->>'workspace' = ${f.workspace}`);
  if (f.cursor && /^\d+$/.test(f.cursor)) where.push(lt(auditLog.id, Number(f.cursor)));
  const rows = await q
    .select({ id: auditLog.id, at: auditLog.at, actor: auditLog.actor, action: auditLog.action, subject: auditLog.subject, detail: auditLog.detail })
    .from(auditLog)
    .where(and(...where))
    .orderBy(desc(auditLog.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map((r) => ({
    id: String(r.id),
    at: r.at.toISOString(),
    actor: r.actor,
    action: publicAction(r.action, f.legacyActions, f.legacyActions || f.legacyProjectActions),
    subject: r.subject,
    detail: (r.detail as Record<string, unknown>) ?? {},
  }));
  return { entries: page, next: rows.length > limit ? page[page.length - 1].id : null };
}

/** The entries as CSV: one row each, detail as compact JSON. */
export function auditCsv(entries: AuditEntry[]): string {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
    // A leading =, +, - or @ is a formula to a spreadsheet: neutralise it.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const head = "id,at,actor,action,subject,workspace,detail";
  return [head, ...entries.map((e) => [e.id, e.at, e.actor, e.action, e.subject, e.detail?.workspace ?? "", e.detail].map(cell).join(","))].join("\n") + "\n";
}

/** Recent entries for one account, newest first — the account's own log,
 *  as queryAudit reads it: the operator's levers (`operator.*`) are not in
 *  it, with a database or without. (Until 30 Oct 2026 the database path
 *  read the table directly and returned them too.) */
export async function recentAudit(tenant: string, limit = 50) {
  const { entries } = await queryAudit({ tenant, limit: Math.min(limit, 200) });
  return entries.map(({ id: _id, ...e }) => e);
}

/** "7d", "24h", "30m", or a date/ISO time — into a moment. */
export function parseWhen(v: string | null, now = Date.now()): Date | undefined {
  if (!v) return undefined;
  const rel = v.trim().match(/^(\d+)\s*(m|h|d)$/);
  if (rel) return new Date(now - Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[2] as "m" | "h" | "d"]);
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw Object.assign(new Error(`expected a time like 7d, 24h or 2026-09-01 — got "${v}"`), { status: 400 });
  return new Date(t);
}
