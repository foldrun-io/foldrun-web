// One of each mail this app sends, for both brands, by the family's template
// keys: the preview (scripts/mail-preview.ts) and mail-templates.test.ts.
// Each goes through its real sender; fetch is replaced, so nothing leaves.
import { switchedOffMail } from "@/platform/webhook-deliveries";
import { flowMailText } from "@/platform/failure-mail";
import { mailFaceOf, BRANDS, type Brand } from "@/platform/team-brand";
import { sendMail, type MailCategory } from "@/lib/mail";
import { sendPlainNotification, sendRunNotification } from "@/lib/notify";
import { evaluateAlerts } from "@/lib/alerts";
import { platform } from "@/lib/platform";
import type { RunRecord } from "@/lib/store";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { SharedMail } from "@/server/mail-shared";

export interface PreviewMail { brand: Brand; id: string; subject: string; html: string; text: string }

export async function previewMails(): Promise<PreviewMail[]> {
  process.env.FOLDRUN_RESEND_API_KEY = "re_preview";
  process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.io";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.ir";
  process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.ir";
  process.env.FOLDRUN_CLOUDAGENT_SITE_URL = "https://cloudagent.ir";
  process.env.FOLDRUN_SECRET_KEY ??= "preview-only-install-key-0123456789";
  const mail = await import("@/server/email");
  const fa = await import("@/server/mail-fa");
  const { CODE_MS } = await import("@/server/code-lifetime");
  const shared = await import("@/server/mail-shared");
  const { expiryNotice } = await import("@/server/key-expiry");
  const { joinedMail, inviteMail } = await import("@/server/waitlist");
  const got: PreviewMail[] = [];
  const real = globalThis.fetch;
  // A project of its own, whose notify: is an address: what a run and an alert send.
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-mails-")), before = { data: process.env.FOLDRUN_DATA, face: platform.mailFace };
  process.env.FOLDRUN_DATA = data;
  fs.mkdirSync(path.join(data, "acme/workspaces/shop"), { recursive: true });
  fs.writeFileSync(path.join(data, "acme/workspaces/shop/AGENTS.md"), "---\nname: shop\nnotify:\n  email: sara@example.com\n  events: [failed, completed, awaiting-approval]\n---\n");
  const run = (status: RunRecord["status"]) => ({
    id: "run-7f3a", flow: "daily-report", status, startedAt: "2026-12-24T05:30:00.000Z", finishedAt: status === "awaiting-approval" ? null : "2026-12-24T05:34:00.000Z",
    ...(status === "completed" ? { summary: "3 new orders" } : {}),
    steps: [{ agent: "writer", instruction: "draft", group: 1, optional: false, attempts: 1, status: status === "completed" ? "completed" : status === "failed" ? "failed" : "awaiting-approval", events: [], result: null, costUsd: 0.12 }],
  }) as unknown as RunRecord;
  const sentOne = async (p: Promise<boolean>) => ({ ok: await p, error: "not sent" });
  try {
    for (const brand of BRANDS) {
      const ca = brand === "cloudagent", name = ca ? "CloudAgent" : "foldrun";
      const origin = ca ? "https://dash.cloudagent.ir" : "https://dash.foldrun.io";
      const url = `${origin}/verify?token=eyJ1IjoiMTIzNDU2Nzg5MCJ9.sample`;
      const to = "sara@example.com", org = "acme", soon = new Date("2027-01-15T09:00:00Z");
      const cred = { key: "re_preview", from: ca ? "CloudAgent <no-reply@cloudagent.ir>" : "foldrun <hello@foldrun.io>" };
      const post = (category: MailCategory, m: { subject: string; text: string } & Partial<SharedMail["layout"]>, workspace?: string) => sendMail({ tenant: org, mail: cred, face: mailFaceOf(brand), to, category, workspace, ...m });
      platform.mailFace = async () => mailFaceOf(brand);
      const [alert] = evaluateAlerts({ failureRate: 0.5, minRuns: 2 } as Parameters<typeof evaluateAlerts>[0], { outcomes: ["failed", "failed", "good"], chargedUsd: 0, live: [] }, "shop", Date.now());
      const locale = ca ? "fa" as const : "en" as const;
      const family = (category: MailCategory, m: SharedMail) => post(category, { subject: m.subject, text: m.text, ...m.layout });
      const all: Record<string, () => Promise<unknown>> = {
        "auth.code": () => family("security", shared.codeMail("signin", "482913", CODE_MS, name, locale)),
        "auth.code.signup": () => family("security", shared.codeMail("signup", "730215", CODE_MS, name, locale)),
        "auth.code.unverified": () => mail.sendUnverifiedCodeEmail(org, to, url, "203.0.113.7", brand),
        "auth.reset": () => mail.sendResetEmail(org, to, url, "203.0.113.7", brand),
        "auth.confirm": () => mail.sendVerifyEmail(org, to, url, { brand }),
        "auth.signup": () => mail.sendSignupLinkEmail(org, to, url, brand),
        "auth.contact_changed": () => mail.sendEmailChangedNotice(org, to, "new@example.com", brand),
        "auth.contact_changed.confirm": () => mail.sendEmailChangeConfirm(org, "new@example.com", to, url, "u1", brand),
        "auth.contact_changed.taken": () => mail.sendEmailTakenNotice(org, to, "old@example.com", brand),
        "auth.factor_changed": () => family("security", shared.factorMail({ factor: "passkey", change: "added", name: "MacBook" }, `${origin}/dashboard/profile`, name, locale)),
        "auth.factor_changed.totp": () => family("security", shared.factorMail({ factor: "totp", change: "removed" }, `${origin}/dashboard/profile`, name, locale)),
        "auth.password_changed": () => mail.platformSend(org, to, ...(ca ? (({ subject, text }) => [subject, text] as const)(fa.securityNoticeMail("رمز عبور شما تغییر کرد", to, "203.0.113.7", name)) : [`${name}: your password was changed`, `Your password was changed on the ${name} profile for ${to} (from 203.0.113.7).

If this was you, there is nothing to do.
`] as const), undefined, "security", undefined, brand),
        "organization.invite": () => mail.sendInviteEmail(org, to, url, { from: "ali@example.com", role: "editor", scope: "all projects", expires: new Date(Date.now() + 7 * 86_400_000) }, brand),
        "organization.invite_result": () => family("invites", shared.inviteResultMail("accepted", to, org, `${origin}/dashboard/settings?tab=members`, locale)),
        "account.welcome": () => family("account", shared.welcomeMail({ organization: org, amount: ca ? fa.welcomeAmount(5, 500) : "500 credits", url: `${origin}/dashboard` }, name, locale)),
        "account.key_expiry": () => post("security", expiryNotice({ label: "ci", prefix: "fr_ab12", expiresAt: soon.toISOString(), tenant: org }, origin, brand)),
        "waitlist.joined": () => post("security", joinedMail(brand, 12, locale)),
        "waitlist.invite": () => post("security", inviteMail(brand, url, soon, locale)),
        "account.webhook_off": () => post("account", switchedOffMail({ brand, workspace: "shop", subId: null, description: null, origin: "https://hooks.example.com", shown: "https://hooks.example.com/…", reason: "every delivery failed for 5 days running", base: origin })),
        "run.failed": () => post("run-alerts", flowMailText(brand, { about: "failed", flow: "daily-report", workspace: "shop", agent: "writer", kind: "timeout", link: `${origin}/dashboard/shop/runs/run-1` }), "shop"),
        "run.secrets": () => post("run-alerts", flowMailText(brand, { about: "secrets", flow: "daily-report", workspace: "shop", missing: ["CRM_TOKEN", "SHEET_ID"], link: `${origin}/dashboard/shop/settings` }), "shop"),
        "run.approval": () => sentOne(sendRunNotification(org, "shop", run("awaiting-approval"))),
        "run.finished": () => sentOne(sendRunNotification(org, "shop", run("completed"))),
        "run.alert": () => sentOne(sendPlainNotification(org, "shop", { event: "alert", headline: alert.headline, detail: alert.detail, fa: alert.fa })),
      };
      for (const [id, send] of Object.entries(all)) {
        const had = got.length;
        globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
          const b = JSON.parse(String(init?.body));
          got.push({ brand, id, subject: b.subject, html: b.html, text: b.text });
          return new Response("{}", { status: 200 });
        }) as typeof fetch;
        const r = (await send()) as { ok: boolean; error?: string };
        if (!r.ok || got.length !== had + 1) throw new Error(`${brand} ${id}: ${r.error ?? "not posted"}`);
      }
    }
  } finally {
    globalThis.fetch = real;
    platform.mailFace = before.face;
    if (before.data === undefined) delete process.env.FOLDRUN_DATA; else process.env.FOLDRUN_DATA = before.data;
    fs.rmSync(data, { recursive: true, force: true });
  }
  return got;
}
