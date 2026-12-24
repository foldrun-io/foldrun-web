// Writes tests/fixtures/family-mails.json: what the family's own templates
// render for our two brands, so server/mail-shared.ts is held to their words.
//   node scripts/family-mails.mjs <path to the family's maillib.ts>
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const from = process.argv[2];
if (!from) { console.error("usage: node scripts/family-mails.mjs <maillib.ts>"); process.exit(2); }
const { renderTemplate } = await import(pathToFileURL(path.resolve(from)).href);
const brand = (name, domain, app) => ({ name, domain, ink: "#0A0A0A", paper: "#FAFAFA", accent: "#0A0A0A", logoUrl: `${app}/mail/mark.png`, fontUrl: "", dashboard: app, console: app, support: `support@${domain}` });
const BRANDS = { en: brand("foldrun", "foldrun.io", "https://dash.foldrun.io"), fa: brand("CloudAgent", "cloudagent.ir", "https://dash.cloudagent.ir") };
const email = "sara@example.com", organization = "acme";
const CASES = {
  "code.signin": ["auth.code", { code: "482913" }],
  "code.signup": ["auth.code.signup", { code: "730215" }],
  "passkey.added": ["auth.factor_changed", { factor: "passkey", change: "added", name: "MacBook" }],
  "passkey.removed": ["auth.factor_changed", { factor: "passkey", change: "removed", name: "MacBook" }],
  "totp.added": ["auth.factor_changed", { factor: "totp", change: "added" }],
  "totp.removed": ["auth.factor_changed", { factor: "totp", change: "removed" }],
  "invite": ["organization.invite", { organization, role: "viewer", inviter: email, url: "https://app.example/join?token=sample" }],
  "result.accepted": ["notify.member_joined", { email, organization, link: "/organization/members" }],
  "result.declined": ["notify.invite_declined", { email, organization, link: "/organization/members" }],
  "result.expired": ["notify.invite_expired", { email, organization, link: "/organization/members" }],
};
const cases = [];
for (const lang of ["en", "fa"]) for (const [id, [template, params]] of Object.entries(CASES)) {
  const { email: m } = renderTemplate(template, params, lang, BRANDS[lang]);
  cases.push({ id, lang, brand: BRANDS[lang], subject: m.subject, html: m.html, text: m.text });
}
fs.writeFileSync(new URL("../tests/fixtures/family-mails.json", import.meta.url), JSON.stringify(cases, null, 1) + "\n");
console.log(`${cases.length} mails written`);
