// CloudAgent's mail is Persian and never says foldrun (owner, 6 Dec 2026), and
// the lifetimes on its pages are Persian too (15 Dec 2026: the forgot page read
// "به مدت 30 minutes" on dash.cloudagent.ir).
//
//   node --import ./tests/register.mjs --test tests/mail-fa.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { lifetimeText, RESET_TTL_MS, VERIFY_TTL_MS, SIGNUP_LINK_TTL_MS } from "../server/lifetimes.ts";
import { CODE_MS } from "../server/code-lifetime.ts";
import * as fa from "../server/mail-fa.ts";
import * as shared from "../server/mail-shared.ts";

const ARABIC_LETTERS = /[؀-ۿ]/;
const LINK = "https://dash.cloudagent.example/reset?token=abc";

test("lifetimeText says a lifetime in Persian digits and units, and English unchanged", () => {
  assert.equal(lifetimeText(RESET_TTL_MS), "30 minutes");
  assert.equal(lifetimeText(RESET_TTL_MS, "fa"), "۳۰ دقیقه");
  assert.equal(lifetimeText(CODE_MS, "fa"), "۵ دقیقه");
  assert.equal(lifetimeText(VERIFY_TTL_MS, "fa"), "۲۴ ساعت");
  assert.equal(lifetimeText(SIGNUP_LINK_TTL_MS, "fa"), "۷ روز");
  assert.equal(lifetimeText(90_000, "fa"), "۹۰ ثانیه");
  assert.equal(lifetimeText(60_000), "1 minute");
});

test("every Persian mail is Persian, names the brand it was given, and carries its code or link", () => {
  const mails = [
    shared.codeMail("signin", "123456", CODE_MS, "CloudAgent", "fa"),
    shared.codeMail("signup", "123456", CODE_MS, "CloudAgent", "fa"),
    fa.resetMail("a@b.ir", LINK, "1.2.3.4", "CloudAgent"),
    fa.unverifiedCodeMail("a@b.ir", LINK, null, "CloudAgent"),
    fa.verifyMail("a@b.ir", LINK, "CloudAgent", 5),
    fa.verifyMail("a@b.ir", LINK, "CloudAgent"),
    fa.signupLinkMail("a@b.ir", LINK, "CloudAgent"),
    fa.emailChangedMail("a@b.ir", "c@d.ir", "CloudAgent"),
    fa.emailChangeConfirmMail("c@d.ir", "a@b.ir", LINK, "CloudAgent"),
    fa.emailTakenMail("c@d.ir", "a@b.ir", "CloudAgent"),
    fa.loginMovedMail("CloudAgent", "acme", "a@b.ir", "c@d.ir"),
  ];
  for (const m of mails) {
    assert.match(m.subject, ARABIC_LETTERS);
    assert.match(m.text, ARABIC_LETTERS);
    assert.doesNotMatch(`${m.subject}\n${m.text}`, /foldrun/i);
    // No English sentence is left behind a Persian one.
    assert.doesNotMatch(m.text.replace(/https?:\/\/\S+/g, "").replace(/\S+@\S+/g, ""), /\b(minutes?|hours?|days?|seconds?|ignore|sign|code)\b/i);
  }
  assert.match(mails[0].text, /123456/);
  assert.match(mails[1].text, /123456/);
  assert.match(mails[0].text, /۵ دقیقه/);
  assert.match(mails[2].text, /۳۰ دقیقه/);
  assert.match(mails[2].text, /1\.2\.3\.4/);
  for (const i of [2, 3, 4, 6, 8]) assert.ok(mails[i].text.includes(LINK), `mail ${i} carries its link`);
});

test("the welcome mail uses the actual grant, Persian digits and the expiry", () => {
  const mail = shared.welcomeMail({ organization: "acme", amount: fa.welcomeAmount(7.25, 725), url: "" }, "CloudAgent", "fa");
  assert.match(mail.subject, /CloudAgent/);
  assert.match(mail.text, /۷۲۵ اعتبار/);
  assert.match(mail.text, /۳۰ روز/);
  assert.doesNotMatch(mail.text, /foldrun|[0-9]/i);
});

test("the address is escaped in the html, and the trial credits are written in Persian digits", async () => {
  const { mailLayout } = await import("@/lib/mail");
  const v = fa.verifyMail("<b>x</b>@b.ir", LINK, "CloudAgent", 5);
  const { html } = mailLayout({ ...v, category: "security" }, { lang: "fa" });
  assert.ok(html.includes("&lt;b&gt;x&lt;/b&gt;@b.ir") && !html.includes("<b>x"), "escaped by the layout");
  assert.match(v.text, /۵ اعتبار/);
});

test("the code mails and the link mails take CloudAgent's Persian text, foldrun's stay as they were", async () => {
  const { default: fs } = await import("node:fs");
  const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  assert.match(read("server/login-codes.ts"), /codeMail\("signin", code, CODE_MS, BRAND_NAMES\[b\], mailLang\(b\)\)/);
  assert.match(read("app/v1/auth/signup/code/route.ts"), /codeMail\("signup", issued\.emailCode!, CODE_MS, BRAND_NAMES\[brand\], mailLang\(brand\)\)/);
  const email = read("server/email.ts");
  for (const f of ["resetMail", "unverifiedCodeMail", "verifyMail", "signupLinkMail", "emailChangedMail", "emailChangeConfirmMail", "emailTakenMail"]) assert.ok(email.includes(`fa.${f}(`), f);
});

test("a security notice is Persian on CloudAgent, with no English sentence and no foldrun; every caller gives both languages", async () => {
  const m = fa.securityNoticeMail("رمز عبور شما تغییر کرد", "a@b.ir", "1.2.3.4", "CloudAgent");
  assert.match(m.subject, /^CloudAgent: رمز عبور/);
  assert.match(m.text, /1\.2\.3\.4/);
  assert.doesNotMatch(m.text.replace(/\S+@\S+/g, ""), /[A-Za-z]{4,}.*(was|your|reset)|foldrun/i);
  const { default: fs } = await import("node:fs");
  const { default: path } = await import("node:path");
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(d, e.name))) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const root = path.join(import.meta.dirname, "..");
  for (const f of [...walk(path.join(root, "app")), ...walk(path.join(root, "server"))]) {
    if (f.endsWith("server/email.ts")) continue;
    const src = fs.readFileSync(f, "utf8");
    for (const call of src.matchAll(/sendSecurityNotice\(([^;]*)/g)) assert.match(call[1], /\{ en: [\s\S]*fa: /, `${path.relative(root, f)}: a notice needs its Persian words`);
  }
});
