// One of each mail this app sends, for both brands, by the family's template
// keys: the preview (scripts/mail-preview.ts) and mail-templates.test.ts.
// Each goes through its real sender; fetch is replaced, so nothing leaves.
import { switchedOffMail } from "@/platform/webhook-deliveries";
import { flowMailText } from "@/platform/failure-mail";
import { mailFaceOf, BRANDS, type Brand } from "@/platform/team-brand";
import { sendMail, type MailCategory } from "@/lib/mail";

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
  const { codeMailText } = await import("@/server/code-lifetime");
  const { expiryNotice } = await import("@/server/key-expiry");
  const { joinedMail, inviteMail } = await import("@/server/waitlist");
  const got: PreviewMail[] = [];
  const real = globalThis.fetch;
  try {
    for (const brand of BRANDS) {
      const ca = brand === "cloudagent", name = ca ? "CloudAgent" : "foldrun";
      const origin = ca ? "https://dash.cloudagent.ir" : "https://dash.foldrun.io";
      const url = `${origin}/verify?token=eyJ1IjoiMTIzNDU2Nzg5MCJ9.sample`;
      const to = "sara@example.com", org = "acme", soon = new Date("2027-01-15T09:00:00Z");
      const cred = { key: "re_preview", from: ca ? "CloudAgent <no-reply@cloudagent.ir>" : "foldrun <hello@foldrun.io>" };
      const post = (category: MailCategory, m: { subject: string; text: string }, workspace?: string) => sendMail({ tenant: org, mail: cred, face: mailFaceOf(brand), to, category, workspace, ...m });
      const locale = ca ? "fa" : "en";
      const all: Record<string, () => Promise<unknown>> = {
        "auth.code": () => post("security", ca ? fa.signInCodeMail("482913", name) : { subject: `Your ${name} sign-in code`, text: codeMailText("482913", name) }),
        "auth.code.unverified": () => mail.sendUnverifiedCodeEmail(org, to, url, "203.0.113.7", brand),
        "auth.reset": () => mail.sendResetEmail(org, to, url, "203.0.113.7", brand),
        "auth.confirm": () => mail.sendVerifyEmail(org, to, url, { brand }),
        "auth.signup": () => mail.sendSignupLinkEmail(org, to, url, brand),
        "auth.contact_changed": () => mail.sendEmailChangedNotice(org, to, "new@example.com", brand),
        "auth.contact_changed.confirm": () => mail.sendEmailChangeConfirm(org, "new@example.com", to, url, "u1", brand),
        "auth.contact_changed.taken": () => mail.sendEmailTakenNotice(org, to, "old@example.com", brand),
        "auth.factor_changed": () => mail.platformSend(org, to, ...(ca ? (({ subject, text }) => [subject, text] as const)(fa.securityNoticeMail("رمز عبور شما تغییر کرد", to, "203.0.113.7", name)) : [`${name}: your password was changed`, `Your password was changed on the ${name} profile for ${to} (from 203.0.113.7).\n\nIf this was you, there is nothing to do.\n`] as const), undefined, "security", undefined, brand),
        "organization.invite": () => mail.sendInviteEmail(org, to, url, { from: "ali@example.com", role: "editor", scope: "all projects", expires: soon }, brand),
        "organization.invite_result": () => post("invites", ca ? fa.inviteResultMail("accepted", to, org) : { subject: `Invite accepted: ${to}`, text: `${to} accepted your invite and is now in the organization "${org}".\n` }),
        "account.welcome": () => post("account", ca ? fa.welcomeMail(name, org, fa.welcomeAmount(5, 500)) : { subject: `Welcome to ${name}`, text: `Your organization "${org}" received a welcome gift of 500 credits. You can run your first flow without topping up.` }),
        "account.key_expiry": () => post("security", expiryNotice({ label: "ci", prefix: "fr_ab12", expiresAt: soon.toISOString(), tenant: org }, origin, brand)),
        "waitlist.joined": () => post("security", joinedMail(brand, 12, locale)),
        "waitlist.invite": () => post("security", inviteMail(brand, url, soon, locale)),
        "account.webhook_off": () => post("account", switchedOffMail({ brand, workspace: "shop", subId: null, description: null, origin: "https://hooks.example.com", shown: "https://hooks.example.com/…", reason: "every delivery failed for 5 days running", base: origin })),
        "run.failed": () => post("run-alerts", flowMailText(brand, { about: "failed", flow: "daily-report", workspace: "shop", agent: "writer", kind: "timeout", link: `${origin}/dashboard/shop/runs/run-1` }), "shop"),
        "run.secrets": () => post("run-alerts", flowMailText(brand, { about: "secrets", flow: "daily-report", workspace: "shop", missing: ["CRM_TOKEN", "SHEET_ID"], link: `${origin}/dashboard/shop/settings` }), "shop"),
      };
      for (const [id, send] of Object.entries(all)) {
        const before = got.length;
        globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
          const b = JSON.parse(String(init?.body));
          got.push({ brand, id, subject: b.subject, html: b.html, text: b.text });
          return new Response("{}", { status: 200 });
        }) as typeof fetch;
        const r = (await send()) as { ok: boolean; error?: string };
        if (!r.ok || got.length !== before + 1) throw new Error(`${brand} ${id}: ${r.error ?? "not posted"}`);
      }
    }
  } finally {
    globalThis.fetch = real;
  }
  return got;
}
