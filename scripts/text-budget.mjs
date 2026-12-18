#!/usr/bin/env node
// Usage: node scripts/text-budget.mjs [--json]
// Measures translated page intros, field help and card descriptions at their
// dashboard call sites. Interpolated values count as one placeholder.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";

const web = fileURLToPath(new URL("../", import.meta.url));
const admin = path.resolve(web, "../foldrun-admin/web");
const budgets = {
  intro: { characters: 110, sentences: 1 },
  help: { characters: 90, sentences: Infinity },
  card: { characters: Infinity, sentences: 1 },
};

function files(root, ext) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true }).filter((name) => name.endsWith(ext)).map((name) => path.join(root, name)).sort();
}

function each(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => each(child, visit));
}

function budgetFor(component, prop) {
  if ((component === "PageHeader" && prop === "description") || (component === "SettingsShell" && prop === "subtitle")) return "intro";
  if (["hint", "help", "helpText"].includes(prop) || (component === "Field" && prop === "description")) return "help";
  if (["description", "blurb"].includes(prop)) return "card";
}

const sources = new Map();
for (const root of [web, admin]) {
  for (const area of ["app/dashboard", "components"]) {
    for (const file of files(path.join(root, area), ".tsx")) {
      sources.set(path.relative(root, file), file);
    }
  }
}

const uses = new Map();
for (const [relative, file] of sources) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const bindings = new Map();
  each(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text;
      // An ambiguous name is resolved only at its direct call sites.
      bindings.set(name, bindings.has(name) ? undefined : node.initializer);
    }
  });
  each(source, (node) => {
    if (!ts.isJsxAttribute(node) || !node.initializer) return;
    const kind = budgetFor(node.parent.parent.tagName.getText(source), node.name.getText(source));
    if (!kind) return;
    const location = `${relative}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    const seen = new Set();
    function read(branch) {
      if (!branch || seen.has(branch)) return;
      seen.add(branch);
      if (ts.isIdentifier(branch)) read(bindings.get(branch.text));
      if (ts.isCallExpression(branch) && ["$t", "$rich"].includes(branch.expression.getText(source))) {
        const argument = branch.arguments[0];
        if (!argument || !ts.isStringLiteral(argument)) return;
        const key = argument.text;
        const usage = uses.get(key) ?? new Map();
        if (!usage.has(kind)) usage.set(kind, location);
        uses.set(key, usage);
        return;
      }
      ts.forEachChild(branch, read);
    }
    // Follow the displayed expression and simple local aliases. Arguments of
    // translations and rich-text render functions supply values, not copy.
    const expression = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
    read(expression);
  });
}

function catalog(root, locale) {
  const directory = path.join(root, "messages", locale);
  return Object.fromEntries(files(directory, ".json").map((file) => [path.basename(file, ".json"), JSON.parse(fs.readFileSync(file, "utf8"))]));
}

const lookup = (data, key) => key.split(".").reduce((value, part) => value?.[part], data);

function variants(parts) {
  return parts.reduce((prefixes, part) => {
    const values = part.type === TYPE.literal ? [part.value]
      : part.type === TYPE.tag ? variants(part.children)
      : part.type === TYPE.plural || part.type === TYPE.select ? Object.values(part.options).flatMap((option) => variants(option.value))
      : ["…"];
    return prefixes.flatMap((prefix) => values.map((value) => prefix + value));
  }, [""]);
}

const report = [];
for (const locale of ["en", "fa"]) {
  const base = catalog(web, locale);
  const overlay = catalog(admin, locale);
  const messages = { ...base, ...overlay };
  const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
  for (const [key, usage] of uses) {
    const message = lookup(messages, key);
    if (typeof message !== "string") continue;
    const text = message.replace(/\{@([\w.]+)\}/g, (_, term) => lookup(messages.terms, term) ?? term)
      .replaceAll("{brand}", locale === "fa" ? "CloudAgent" : "foldrun");
    const lengths = variants(parse(text)).map((variant) => {
      const words = variant.replace(/\s+/g, " ").trim();
      const sentences = [...segmenter.segment(words.replace(/[.?](?=\w)|\.(?=\.+\/)/g, "·"))].filter(({ segment }) => /[\p{L}\p{N}]/u.test(segment)).length;
      return { characters: [...words].length, sentences };
    });
    const characters = Math.max(...lengths.map((length) => length.characters));
    const sentences = Math.max(...lengths.map((length) => length.sentences));
    const over = [...usage].filter(([kind]) => characters > budgets[kind].characters || sentences > budgets[kind].sentences);
    if (over.length) {
      report.push({ locale, key, characters, sentences, uses: Object.fromEntries(over), message });
    }
  }
}
report.sort((a, b) => a.locale.localeCompare(b.locale) || a.key.localeCompare(b.key));

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ count: report.length, messages: report }, null, 2));
} else {
  console.log(`${report.length} messages over budget`);
  for (const row of report) {
    const places = Object.entries(row.uses).map(([kind, place]) => `${kind} at ${place}`).join(", ");
    console.log(`${row.locale} ${row.key} (${row.characters} chars, ${row.sentences} sentences; ${places}) ${row.message}`);
  }
}
