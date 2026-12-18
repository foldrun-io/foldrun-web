#!/usr/bin/env node
// Writes server/openapi-routes.ts: every route under app/v1 (and /s/<token>),
// the methods its route.ts exports, and the one-line description its row in
// foldrun-docs/api.md gives it. The same two sources the "every API route is
// in docs/api.md" guard in tests/consistency.test.ts reads — so the spec at
// /v1/openapi.json cannot list a route that does not exist, or miss one that
// does (tests/openapi.test.ts regenerates in memory and compares).
//
//   node scripts/gen-openapi.mjs            rewrite server/openapi-routes.ts
//   node scripts/gen-openapi.mjs --check    exit 1 if it is stale

import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const webRoot = path.join(here, "..");

/** @returns {{ path: string, methods: string[] }[]} */
export function walkRoutes(root = webRoot) {
  const apiRoot = path.join(root, "app/v1");
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name === "route.ts") {
        const rel = "/v1/" + path.relative(apiRoot, dir).split(path.sep).join("/");
        // Support's view-as hand-over (hosted only, foldrun-admin's) is not
        // part of the public API or its spec.
        if (PRIVATE_ROUTE.test(rel)) continue;
        // The answer to a path no route takes is no route of its own.
        if (FALLBACK_ROUTE.test(rel)) continue;
        const src = fs.readFileSync(full, "utf8");
        out.push({ path: rel.replace(/\/$/, ""), methods: methodsOf(src), idempotent: idempotentOf(src) });
      }
    }
  };
  walk(apiRoot);
  const share = path.join(root, "app/s/[token]/route.ts");
  if (fs.existsSync(share)) out.push({ path: "/s/[token]", methods: methodsOf(fs.readFileSync(share, "utf8")), idempotent: [] });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function methodsOf(src) {
  const order = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];
  const found = new Set([...src.matchAll(/^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|HEAD)\b/gm)].map((m) => m[1]));
  return order.filter((m) => found.has(m));
}

/** The methods that answer through server/idempotency.ts: an exported
 *  handler whose body returns idempotent(…) — anywhere in it, not only as
 *  its first statement (the import route checks the body's size first, and
 *  was missed while this looked only at the opening line). The body is
 *  read up to the next `}` at the start of a line. */
function idempotentOf(src) {
  const out = [];
  for (const m of src.matchAll(/^export (?:async )?function (POST|PUT|PATCH|DELETE)\b/gm)) {
    const rest = src.slice(m.index);
    const end = rest.search(/^\}/m);
    // `return idempotent(…)`, or as the fallback of the returned expression
    // (`return (await notOffered(req)) ?? idempotent(…)`, billing's checkout, 16 Dec 2026).
    if (/\breturn\b[^;]*?\b(?:idempotent|idempotentSkillUpload)\(/.test(end === -1 ? rest : rest.slice(0, end))) out.push(m[1]);
  }
  return out;
}

/** Hosted-only routes laid over this tree (support's view-as hand-over) —
 *  never described here. The operator console is its own application
 *  (foldrun-admin/console, 30 Oct 2026) and has no route in this tree. */
export const PRIVATE_ROUTE = /^\/v1\/support(\/|$)/;

/** app/v1/[[...unknown]]: the JSON 404 for any /v1 path no route takes. */
export const FALLBACK_ROUTE = /^\/v1\/\[\[\.\.\.unknown\]\]$/;

/** Name public path parameters independently of the route folders. */
export const openapiPath = (p) => p.replace(/\[(?:\.\.\.)?([a-zA-Z]+)\]/g, (_, name) => {
  const publicName = { workspace: "project", tenant: "organization" }[name] ?? name;
  return `{${publicName}}`;
});

// foldrun-docs's own function, beside api.md: with no docs checkout there is
// no api.md either.
const docsModule = new URL("../../foldrun-docs/customer-docs.mjs", import.meta.url);
const { withoutBrandMarks } = fs.existsSync(docsModule) ? await import(docsModule.href) : {};

/** The row's third cell in api.md, by route shape. */
export function summaries(apiMd) {
  // The docs' brand marks (HTML comments for docs.cloudagent.ir) are no part
  // of a route's description, however the text was handed in.
  if (withoutBrandMarks) apiMd = withoutBrandMarks(apiMd);
  else if (/<!--\s*(?:brand:|\/brand)/.test(apiMd)) throw new Error("gen-openapi: api.md carries brand marks and foldrun-docs/customer-docs.mjs is not beside it to take them out");
  const rows = new Map();
  for (const line of apiMd.split("\n")) {
    if (!line.startsWith("|")) continue;
    // A cell may hold an escaped pipe (`true \| false`): split on the others.
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
    const routeCell = (cells[1] ?? "").replace(/`/g, "").replace(/\?[^\s·]*/g, "");
    if (!routeCell.startsWith("/")) continue;
    const text = (cells[3] ?? "").replace(/`/g, "").replace(/\s+/g, " ").trim();
    for (const r of routeCell.split(/\s*·\s*/)) {
      const shape = r.replace(/<[a-zA-Z]+>/g, "<>");
      if (!rows.has(shape) && text) rows.set(shape, text.length > 240 ? text.slice(0, 237) + "…" : text);
    }
  }
  return rows;
}

export function collect(root = webRoot, apiMd = readApiMd(root)) {
  const rows = summaries(apiMd);
  return walkRoutes(root).map((r) => {
    const shape = r.path.replace(/\[[^\]]+\]/g, "<>");
    // A row may be written with a prefix the route shape omits (/s/<token>).
    let summary = rows.get(shape);
    if (!summary) for (const [k, v] of rows) if (k.endsWith(shape)) { summary = v; break; }
    const path = openapiPath(r.path);
    // Method names generated from operation IDs must survive placeholder renames.
    const operationPath = r.path.replace(/\[(?:\.\.\.)?([a-zA-Z]+)\]/g, "{$1}");
    return { path, ...(operationPath !== path ? { operationPath } : {}), methods: r.methods, ...(r.idempotent.length ? { idempotent: r.idempotent } : {}), summary: summary ?? "" };
  });
}

function readApiMd(root) {
  try {
    // The docs' brand marks (HTML comments for docs.cloudagent.ir) are not
    // part of any route's description.
    return fs.readFileSync(path.join(root, "../foldrun-docs/api.md"), "utf8");
  } catch {
    return "";
  }
}

export function render(routes) {
  return `// GENERATED by scripts/gen-openapi.mjs from app/v1 and foldrun-docs/api.md.
// Do not edit: run \`node scripts/gen-openapi.mjs\`. tests/openapi.test.ts fails
// when a route is added or removed without regenerating.

export interface RouteEntry {
  path: string;
  /** Original template used to derive stable SDK operation IDs. */
  operationPath?: string;
  methods: string[];
  /** Methods that honour Idempotency-Key. */
  idempotent?: string[];
  summary: string;
}

export const ROUTES: RouteEntry[] = [
${routes.map((r) => `  ${JSON.stringify(r)},`).join("\n")}
];
`;
}

const target = path.join(webRoot, "server/openapi-routes.ts");
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const text = render(collect());
  if (process.argv.includes("--check")) {
    const now = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
    if (now !== text) {
      console.error("server/openapi-routes.ts is stale — run node scripts/gen-openapi.mjs");
      process.exit(1);
    }
  } else {
    fs.writeFileSync(target, text);
    console.log(`wrote ${path.relative(process.cwd(), target)}`);
  }
}
