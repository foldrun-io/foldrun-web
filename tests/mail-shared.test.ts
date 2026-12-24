// The mails every platform of the family sends for the same event are the
// same mail (FOL-536): ours against the family's own output for our brands
// (tests/fixtures/family-mails.json, made by scripts/family-mails.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { codeMail, factorMail, inviteMail, inviteResultMail, type MailLang, type SharedMail } from "../server/mail-shared.ts";
import { renderMail, type MailBrand } from "@/lib/mail-layout";

interface Case { id: string; lang: MailLang; brand: MailBrand; subject: string; html: string; text: string }
const cases = JSON.parse(fs.readFileSync(new URL("./fixtures/family-mails.json", import.meta.url), "utf8")) as Case[];

/** What differs by decision: our word for a person's login, no code in a
 *  subject, no alt words on the mark, and where the button of ours goes. */
const ours = (s: string) => s
  .replace(/\baccount\b/g, "profile").replace(/حساب(?= شما| CloudAgent)/g, "نمایهٔ").replaceAll("حساب", "نمایه")
  .replace(/: \d{6}<\/title>/, "</title>")
  .replace(/(height="28") alt="[^"]*"/, '$1 alt=""')
  .replaceAll("/profile/security", "/dashboard/profile").replaceAll("/account/security", "/dashboard/profile").replaceAll("/organization/members", "/dashboard/settings?tab=members");

const make = (c: Case): SharedMail => {
  const [kind, what] = c.id.split("."), name = c.brand.name, app = c.brand.dashboard;
  if (kind === "code") return codeMail(what as "signin", /\d{6}/.exec(c.text)![0], 10 * 60_000, name, c.lang);
  if (kind === "passkey" || kind === "totp") return factorMail({ factor: kind, change: what as "added", name: "MacBook" }, `${app}/dashboard/profile`, name, c.lang);
  if (kind === "invite") return inviteMail({ from: "sara@example.com", organization: "acme", role: "viewer", scope: "all projects", expires: new Date(Date.now() + 7 * 86_400_000), url: "https://app.example/join?token=sample" }, name, c.lang);
  return inviteResultMail(what as "accepted", "sara@example.com", "acme", `${app}/dashboard/settings?tab=members`, c.lang);
};

test("each shared mail is the family's, in both languages", () => {
  assert.equal(cases.length, 20);
  for (const c of cases) {
    const m = make(c), at = `${c.lang} ${c.id}`;
    const got = renderMail({ subject: m.subject, ...m.layout }, c.lang, c.brand);
    assert.equal(got.subject, ours(c.subject).replace(/: \d{6}$/, ""), at);
    // Not true here, so ours has its own sentence (mail-shared.ts).
    if (c.id === "totp.added") { assert.equal(m.layout.heading, c.lang === "en" ? "Authenticator app on" : "نرم‌افزار احراز هویت فعال شد"); continue; }
    // The outcome of an invite is a notice a person can turn off there, and not here: the footers differ.
    const cut = (s: string, end: string) => (c.id.startsWith("result.") ? s.slice(0, s.indexOf(end)) : s);
    assert.equal(cut(got.text, "\n--\n"), cut(ours(c.text), "\n--\n"), at);
    if (!c.id.startsWith("result.")) assert.equal(got.html, ours(c.html), at);
  }
});

test("an invite says how long it still works, and what it opens when that is not everything", () => {
  const at = Date.parse("2026-12-24T00:00:00Z");
  const d = { from: "ali@example.com", organization: "acme", role: "editor", scope: "shop and 2 more", expires: new Date(at + 86_400_000), url: "https://x.example/i" };
  assert.match(inviteMail(d, "foldrun", "en", at).text, /Access: shop and 2 more[\s\S]*works for 1 day\./);
  assert.match(inviteMail(d, "CloudAgent", "fa", at).text, /دسترسی: shop و ۲ پروژهٔ دیگر[\s\S]*۱ روز/);
});
