// The mails every platform of the family sends for the same event: the same
// subject, heading, words, order and button, in English and Persian; only
// the name, the mark and the word for the person's login (here "profile")
// are the platform's. tests/mail-shared.test.ts holds each to the family's
// own output (tests/fixtures/family-mails.json, made by
// scripts/family-mails.mjs): change the words there first, then here.
//
// Three things are this platform's own: what an authenticator app does after
// it is added and the welcome's introduction (the family's sentences would
// not be true here), and a code is never in a subject, which a locked phone
// shows (login-code-db.test.ts).

import type { MailBlock } from "@/lib/mail-layout";

export type MailLang = "en" | "fa";
export interface SharedMail {
  subject: string;
  text: string;
  layout: { heading: string; preheader: string; blocks: MailBlock[]; reason: string };
}

const DAY = 86_400_000;
const digits = (x: string | number, lang: MailLang) => (lang === "fa" ? String(x).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]) : String(x));
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (all, k: string) => v[k] ?? all);

const WORDS = {
  en: {
    codeTime: "The code works for {min} minutes. If you did not ask for it, ignore this email.",
    neverShare: "Never share this code; our staff will never ask for it.",
    reasonProfile: "This email is about your {brand} profile.",
    reasonAddress: "This email was sent to this address because someone entered it on {brand}.",
    reasonOrganization: "You get this email because you are a member of \"{organization}\".",
    security: "Security settings",
    open: "Open in the dashboard",
    access: "Access",
    code: {
      signin: { subject: "{brand} sign-in code", heading: "Your sign-in code", lead: "Enter this code to sign in to {brand}." },
      signup: { subject: "{brand} verification code", heading: "Confirm your email", lead: "Enter this code to create your {brand} profile." },
    },
    factor: {
      totp: {
        added: { subject: "An authenticator app was set up", heading: "Authenticator app on", body: "An authenticator app was added to your profile. From now on, signing in with your password also asks for its code." },
        removed: { subject: "The authenticator app was removed", heading: "Authenticator app removed", body: "The authenticator app was removed from your profile. It no longer confirms actions on it." },
        warning: "If this was not you, check Security settings and sign out everywhere.",
      },
      passkey: {
        added: { subject: "A passkey was added", heading: "New passkey", body: "The passkey \"{name}\" was added to your profile." },
        removed: { subject: "A passkey was removed", heading: "Passkey removed", body: "The passkey \"{name}\" was removed from your profile." },
        warning: "If this was not you, remove it in Security settings and sign out everywhere.",
      },
    },
    invite: {
      subject: "Join \"{organization}\" on {brand}", preheader: "as {role}", heading: "You are invited to \"{organization}\"",
      body: "{inviter} invited you to join \"{organization}\" on {brand} as {role}.", button: "Accept the invite",
      note: "The invite works for {days} days. If you did not expect it, ignore it.",
    },
    result: {
      accepted: "{email} joined the organization", declined: "{email} declined the invite to the organization", expired: "The invite to {email} expired unused",
      someone: "Someone with the link",
    },
    roles: { owner: "owner", admin: "admin", editor: "editor", viewer: "viewer" },
    welcome: {
      subject: "Welcome to {brand}", heading: "Welcome", preheader: "Run your first flow in a few minutes.",
      intro: "Your organization \"{organization}\" on {brand} is ready, with a welcome gift of {amount}. Write agents and flows, test them, and run them on a schedule, on a webhook or by hand.",
      start: "You can run your first flow without topping up.",
      button: "Get started",
      note: "The gift is spent before top-ups and expires after 30 days. Billing shows what is left.",
    },
  },
  fa: {
    codeTime: "این کد {min} دقیقه اعتبار دارد. اگر شما درخواست نکرده‌اید، این ایمیل را نادیده بگیرید.",
    neverShare: "این کد را به هیچ‌کس ندهید؛ کارکنان ما هرگز آن را نمی‌خواهند.",
    reasonProfile: "این ایمیل دربارهٔ نمایهٔ شما در {brand} است.",
    reasonAddress: "این ایمیل به این آدرس فرستاده شد، چون کسی آن را در {brand} وارد کرد.",
    reasonOrganization: "این ایمیل را می‌گیرید چون عضو سازمان «{organization}» هستید.",
    security: "تنظیمات امنیت",
    open: "باز کردن در داشبورد",
    access: "دسترسی",
    code: {
      signin: { subject: "کد ورود", heading: "کد ورود شما", lead: "برای ورود به {brand} این کد را وارد کنید." },
      signup: { subject: "کد تایید", heading: "ایمیل خود را تایید کنید", lead: "برای ایجاد نمایهٔ {brand} این کد را وارد کنید." },
    },
    factor: {
      totp: {
        added: { subject: "نرم‌افزار احراز هویت فعال شد", heading: "نرم‌افزار احراز هویت فعال شد", body: "نرم‌افزار احراز هویت به نمایهٔ شما افزوده شد. از این پس برای ورود با رمز عبور، کد آن هم لازم است." },
        removed: { subject: "نرم‌افزار احراز هویت حذف شد", heading: "نرم‌افزار احراز هویت حذف شد", body: "نرم‌افزار احراز هویت از نمایهٔ شما حذف شد و دیگر کارهای نمایه را تایید نمی‌کند." },
        warning: "اگر این کار شما نبود، تنظیمات امنیت را بررسی کنید و از همه نشست‌ها خارج شوید.",
      },
      passkey: {
        added: { subject: "کلید عبور جدید افزوده شد", heading: "کلید عبور جدید", body: "کلید عبور «{name}» به نمایهٔ شما افزوده شد." },
        removed: { subject: "کلید عبور حذف شد", heading: "کلید عبور حذف شد", body: "کلید عبور «{name}» از نمایهٔ شما حذف شد." },
        warning: "اگر این کار شما نبود، در تنظیمات امنیت آن را حذف کنید و از همه نشست‌ها خارج شوید.",
      },
    },
    invite: {
      subject: "دعوت به سازمان «{organization}» در {brand}", preheader: "با نقش {role}", heading: "به سازمان «{organization}» دعوت شده‌اید",
      body: "{inviter} شما را به سازمان «{organization}» در {brand} با نقش {role} دعوت کرده است.", button: "پذیرفتن دعوت",
      note: "این دعوت {days} روز اعتبار دارد. اگر انتظارش را نداشتید، نادیده‌اش بگیرید.",
    },
    result: {
      accepted: "{email} به سازمان پیوست", declined: "{email} دعوت به سازمان را رد کرد", expired: "دعوت {email} بدون پذیرفتن منقضی شد",
      someone: "کسی که پیوند را داشت",
    },
    roles: { owner: "مالک", admin: "ادمین", editor: "ویرایشگر", viewer: "بیننده" },
    welcome: {
      subject: "به {brand} خوش آمدید", heading: "خوش آمدید", preheader: "اولین فلوی خود را در چند دقیقه اجرا کنید.",
      intro: "سازمان «{organization}» شما در {brand} آماده است و هدیهٔ خوشامدگویی به ارزش {amount} گرفته است. ایجنت و فلو بنویسید، آزمایش کنید و با زمان‌بندی، وب‌هوک یا دستی اجرا کنید.",
      start: "بدون افزایش اعتبار می‌توانید اولین فلوی خود را اجرا کنید.",
      button: "شروع کنید",
      note: "این هدیه پیش از اعتبار خریداری‌شده مصرف می‌شود و پس از ۳۰ روز منقضی می‌شود. مانده را در بخش مالی ببینید.",
    },
  },
} as const;

const plain = (blocks: MailBlock[]) => blocks.map((b) => ("p" in b ? b.p : "code" in b ? b.code : "note" in b ? b.note : "button" in b ? `${b.button.label}:\n${b.button.url}` : "facts" in b ? b.facts.map(([k, v]) => `${k}: ${v}`).join("\n") : "")).join("\n\n") + "\n";
const made = (subject: string, layout: SharedMail["layout"]): SharedMail => ({ subject, text: plain(layout.blocks), layout });

/** A one-time code: in the body only, never the subject. */
export function codeMail(kind: "signin" | "signup", code: string, ms: number, brand: string, lang: MailLang): SharedMail {
  const w = WORDS[lang], k = w.code[kind], v = { brand };
  const lead = fill(k.lead, v);
  return made(fill(k.subject, v), {
    heading: k.heading, preheader: lead, reason: fill(w.reasonAddress, v),
    blocks: [{ p: lead }, { code }, { note: fill(w.codeTime, { min: digits(Math.round(ms / 60_000), lang) }) }, { note: w.neverShare }],
  });
}

export interface FactorChange { factor: "totp" | "passkey"; change: "added" | "removed"; name?: string }

/** A way of signing in was added or removed. */
export function factorMail(c: FactorChange, settingsUrl: string, brand: string, lang: MailLang): SharedMail {
  const w = WORDS[lang], f = w.factor[c.factor], k = f[c.change];
  return made(k.subject, {
    heading: k.heading, preheader: c.factor === "passkey" ? c.name ?? "" : k.heading, reason: fill(w.reasonProfile, { brand }),
    blocks: [{ p: fill(k.body, { name: c.name ?? "" }) }, { p: f.warning }, ...(settingsUrl ? [{ button: { label: w.security, url: settingsUrl } }] : [])],
  });
}

/** platform scope.ts describeScope's words, in Persian (project names stay). */
const faScope = (s: string) =>
  s === "no projects" ? "هیچ پروژه‌ای" : s.replace(/ and (\d+) more$/, (_m, n: string) => ` و ${digits(n, "fa")} پروژهٔ دیگر`).replace(/ and /, " و ");

/** An invite. What it opens is said only when it is not the whole organization. */
export function inviteMail(d: { from: string; organization: string; role: string; scope: string; expires: Date; url: string }, brand: string, lang: MailLang, now = Date.now()): SharedMail {
  const w = WORDS[lang], i = w.invite;
  const role = (w.roles as Record<string, string>)[d.role] ?? d.role;
  const v = { brand, role, organization: d.organization, inviter: d.from };
  const days = Math.max(1, Math.ceil((d.expires.getTime() - now) / DAY - 0.01));
  return made(fill(i.subject, v), {
    heading: fill(i.heading, v), preheader: fill(i.preheader, v), reason: fill(w.reasonAddress, v),
    blocks: [
      { p: fill(i.body, v) },
      ...(d.scope === "all projects" ? [] : [{ facts: [[w.access, lang === "fa" ? faScope(d.scope) : d.scope]] as [string, string][] }]),
      { button: { label: i.button, url: d.url } },
      { note: lang === "en" && days === 1 ? fill(i.note, { days: "1" }).replace("1 days", "1 day") : fill(i.note, { days: digits(days, lang) }) },
    ],
  });
}

/** To the one who invited: how it ended. `who` is null for a link given to anyone. */
export function inviteResultMail(outcome: "accepted" | "declined" | "expired", who: string | null, organization: string, membersUrl: string, lang: MailLang): SharedMail {
  const w = WORDS[lang], title = fill(w.result[outcome], { email: who ?? w.result.someone });
  return made(title, {
    heading: title, preheader: title, reason: fill(w.reasonOrganization, { organization }),
    blocks: membersUrl ? [{ button: { label: w.open, url: membersUrl } }] : [{ p: title }],
  });
}

export function welcomeMail(d: { organization: string; amount: string; url: string }, brand: string, lang: MailLang): SharedMail {
  const w = WORDS[lang], k = w.welcome, v = { brand, organization: d.organization, amount: d.amount };
  return made(fill(k.subject, v), {
    heading: k.heading, preheader: k.preheader, reason: fill(w.reasonProfile, v),
    blocks: [{ p: fill(k.intro, v) }, { p: k.start }, ...(d.url ? [{ button: { label: k.button, url: d.url } }] : []), { note: k.note }],
  });
}
