// Every mail the platform sends, in the layout, with sample data, as pages to
// look at (FOL-536). It runs the real senders with the network replaced, so
// what it shows is what is posted. Nothing is sent.
//   node --import ./tests/register.mjs scripts/mail-preview.ts <folder>
import fs from "node:fs";
import path from "node:path";
import { previewMails } from "../tests/mail-samples.ts";

const out = process.argv[2];
if (!out) { console.error("usage: scripts/mail-preview.ts <folder>"); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const mails = await previewMails();
// The marks are put in the page: their address serves them only once released.
const mark = (brand: string) => `data:image/png;base64,${fs.readFileSync(new URL(`../public/mail/${brand}.png`, import.meta.url)).toString("base64")}`;
for (const m of mails) fs.writeFileSync(path.join(out, `${m.brand}.${m.id}.html`), m.html.replace(/https:\/\/[^"]+\/mail\/(foldrun|cloudagent)\.png/g, (_u, b: string) => mark(b)));
fs.writeFileSync(path.join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>Mail preview</title><body style="font:14px system-ui;margin:24px;background:#eee">` +
  mails.map((m) => `<h3>${m.brand} · ${m.id}</h3><p dir="auto">${esc(m.subject)}</p><iframe src="${m.brand}.${m.id}.html" style="width:640px;height:620px;border:0;background:#fff"></iframe>`).join(""));
console.log(`${mails.length} mails in ${out}`);
process.exit(0);
