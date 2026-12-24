// Every mail in one layout (FOL-536): each template for both brands, and no
// way round core's sendMail.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { previewMails } from "./mail-samples.ts";

const mails = await previewMails();

test("each mail: the layout, its brand, at most one button, its text copy", () => {
  assert.equal(new Set(mails.map((m) => m.id)).size * 2, mails.length);
  for (const m of mails) {
    const at = `${m.brand} ${m.id}`, ca = m.brand === "cloudagent";
    assert.match(m.html, /^<!doctype html>/, at);
    assert.match(m.html, new RegExp(`src="https://dash\\.${ca ? "cloudagent\\.ir/mail/cloudagent" : "foldrun\\.io/mail/foldrun"}\\.png"`), at);
    assert.ok((m.html.match(/padding:10px 20px/g) ?? []).length <= 1, `${at}: one button`);
    assert.ok(m.text.trim().length > 40, at);
    if (ca) assert.doesNotMatch(m.subject + m.html + m.text, /foldrun/i, `${at}: never foldrun`);
    if (ca && /[\u0600-\u06FF]/.test(m.subject)) assert.match(m.html, /<html lang="fa" dir="rtl">/, at);
  }
});

test("a code is in the code box and never in the subject", () => {
  for (const m of mails.filter((x) => x.id === "auth.code")) {
    assert.match(m.html, />482913<\/div>/);
    assert.doesNotMatch(m.subject, /482913/);
  }
});

test("a sign-in link is a button, and whole in the text copy", () => {
  for (const id of ["auth.reset", "auth.confirm", "auth.signup", "auth.contact_changed.confirm", "auth.code.unverified", "organization.invite", "waitlist.invite"]) {
    for (const m of mails.filter((x) => x.id === id)) {
      assert.match(m.html, /padding:10px 20px/, `${m.brand} ${id}: a button`);
      assert.doesNotMatch(m.html, />(Open|باز کردن)<\/a>/, `${m.brand} ${id}: that says what it does`);
      assert.match(m.text, /https:\/\/dash\.[a-z.]+\/verify\?token=\S+sample/, `${m.brand} ${id}`);
    }
  }
});

test("nothing sends mail but core's sendMail, and no caller drops the brand", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const core = path.resolve(root, "../foldrun-core");
  for (const repo of [root, path.resolve(root, "../foldrun-platform"), core]) {
    // Walked, not asked of git: the hosted build tests a copy with no repository.
    const files = ["app", "server", "lib", "src", "components"].flatMap((d) => {
      const dir = path.join(repo, d);
      return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(d, f)) : [];
    });
    assert.ok(files.length > 20, repo);
    for (const f of files) {
      const src = fs.readFileSync(path.join(repo, f), "utf8");
      if (!/(^|\/)src\/mail\.ts$/.test(f)) assert.doesNotMatch(src, /["'`]https:\/\/api\.resend\.com\/emails/, `${f}: send through core's sendMail`);
      if (repo !== core && src.includes("sendMail(")) assert.doesNotMatch(src, /\bface: null\b/, `${f}: pass mailFaceOf(brand)`);
    }
  }
});
