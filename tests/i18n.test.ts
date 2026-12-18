// The dashboard's words live in messages/<locale>/*.json, not in the code
// (owner, 17 Nov 2026: "the whole platform to be moved to language files and
// for now only english, later we can add persian"). This file holds that:
//
// - every message compiles as ICU once its {@term.form} references are
//   expanded, and none is left unexpanded;
// - every $t("…") key the code names is in the catalog, and every key in the
//   catalog is named somewhere (no dead sentences for a translator to do);
// - the ratchet: text still written in code (tests/i18n-baseline.json) may
//   only shrink. New text goes through $t(); `node scripts/i18n-scan.mjs
//   --baseline` rewrites the file after moving some, and refuses to add.
//
//   node --import ./tests/register.mjs --test tests/i18n.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parse } from "@formatjs/icu-messageformat-parser";
import { MESSAGES, expandTerms, $t, $rich, DIR, LOCALE } from "@/i18n";
import { BASELINE, WEB, census, dashboardFiles, fingerprint, hardcoded } from "../scripts/i18n-scan.mjs";
import { SYNTAX, rawValues } from "../scripts/i18n-values.mjs";

type Tree = { [k: string]: string | Tree };
function leaves(t: Tree, at = ""): [string, string][] {
  return Object.entries(t).flatMap(([k, v]) => (typeof v === "string" ? [[at + k, v] as [string, string]] : leaves(v, `${at}${k}.`)));
}
const ALL = leaves(MESSAGES as unknown as Tree);

test("English is the locale, left to right", () => {
  assert.equal(LOCALE, "en");
  assert.equal(DIR, "ltr");
});

test("every message compiles as ICU, with every term expanded", () => {
  assert.ok(ALL.length > 0);
  for (const [key, msg] of ALL) {
    assert.ok(!/\{@/.test(msg), `${key}: a term reference was not expanded: ${msg}`);
    assert.doesNotThrow(() => parse(msg), `${key}: not a valid ICU message: ${msg}`);
  }
});

test("a term is defined once and reaches every sentence that names it", () => {
  const out = expandTerms({ a: "Delete this {@workspace.one}?", b: { c: "All {@workspace.other}" } }, { workspace: { one: "project", other: "projects" } });
  assert.deepEqual(out, { a: "Delete this project?", b: { c: "All projects" } });
  assert.throws(() => expandTerms({ a: "{@nope.one}" }, {}), /unknown term/);
  assert.throws(() => expandTerms({ a: "{@workspace.few}" }, { workspace: { one: "x" } }), /no form "few"/);
  // ICU syntax in a term is quoted, so a term can never break a message.
  assert.equal(expandTerms({ a: "{@t.one}" }, { t: { one: "a{b}" } }).a, "'a{b}'");
});

test("the terms read as the product names them", () => {
  assert.equal($t("common.workspaceOne"), "project");
  assert.equal($t("common.workspaceOther"), "projects");
  assert.equal($t("settings.keys.keyOpensScoped", { n: 1 }), "The key will open the 1 project you can open, at the role you pick — never above your own.");
  assert.equal($t("settings.keys.keyOpensScoped", { n: 3 }), "The key will open the 3 projects you can open, at the role you pick — never above your own.");
});

test("a sentence with markup keeps its markup, drawn by the page's own elements", () => {
  const out = $rich("limits.page.warningsHaveNowhereToGoThe", { link: (chunks) => ({ type: "a", chunks }) as never }) as unknown[];
  assert.ok(Array.isArray(out));
  assert.equal(out[0], "Warnings have nowhere to go: the organization has no notify: destination. ");
  assert.deepEqual(out[1], { type: "a", chunks: ["Set one"] });
});

test("every key the code names is in the catalog, and every catalog key is used", () => {
  const known = new Set(ALL.map(([k]) => k));
  const used = new Set<string>();
  for (const f of dashboardFiles()) {
    const src = fs.readFileSync(path.join(WEB, f), "utf8");
    for (const m of src.matchAll(/\$(?:t|rich)\(\s*"([^"]+)"/g)) {
      used.add(m[1]);
      assert.ok(known.has(m[1]), `${f}: "${m[1]}" is not in messages/en`);
    }
    assert.ok(!/\$(?:t|rich)\(\s*[`'][^"]/.test(src), `${f}: $t() and $rich() take a key written in double quotes, so this test can see it`);
  }
  // Resolved the way use-intl resolves it (a dot is a level), not as a
  // string: a namespace with a dot in it would pass a string lookup and
  // still draw the key itself on the page.
  for (const k of used) {
    let at: unknown = MESSAGES;
    for (const part of k.split(".")) at = at && typeof at === "object" ? (at as Record<string, unknown>)[part] : undefined;
    assert.equal(typeof at, "string", `"${k}" does not resolve in use-intl (a dot inside a name?)`);
  }
  const dead = [...known].filter((k) => !used.has(k));
  assert.deepEqual(dead, [], `keys no code uses — remove them: ${dead.join(", ")}`);
});

test("text written in code only shrinks: new text goes through $t()", () => {
  const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, Record<string, number>>;
  const now = census() as Record<string, Record<string, number>>;
  const added: string[] = [];
  for (const [f, counts] of Object.entries(now)) {
    for (const [fp, n] of Object.entries(counts)) {
      if (n > (base[f]?.[fp] ?? 0)) {
        const where = (hardcoded(f) as { text: string; line: number }[]).find((h) => fingerprint(h.text) === fp);
        added.push(`${f}:${where?.line} "${where?.text.slice(0, 80)}"`);
      }
    }
  }
  assert.deepEqual(added, [], `text added in code instead of messages/en — put it in a language file and use $t():\n${added.join("\n")}`);
});

test("a value the code compares is shown through its label, not as the raw word", () => {
  // components/value-labels.ts gives a status, a role, an outcome its words;
  // only file syntax (network: trusted, transport: mcp) is shown as written.
  const raw = (rawValues() as { at: string; expr: string; words: string[] }[]).filter((v) => !v.words.every((w) => SYNTAX.has(w)));
  assert.deepEqual(raw.map((v) => `${v.at} ${v.expr} [${v.words.join(", ")}]`), [], "show these through a label in components/value-labels.ts");
});

test("a plural is chosen by the message, never built from English in code", () => {
  // `${n} file${n === 1 ? "" : "s"}` only works in English: write
  // {n, plural, one {# file} other {# files}} in the message instead.
  const found: string[] = [];
  for (const f of dashboardFiles()) {
    const src = fs.readFileSync(path.join(WEB, f), "utf8");
    src.split("\n").forEach((line, i) => {
      if (/[!=]==? ?1 \? "(s|es)?" : "(s|es)?"/.test(line) && /"(s|es)"/.test(line)) found.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(found, [], "use an ICU plural in messages/en");
});
