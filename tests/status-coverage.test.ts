// Every status a route file returns on purpose is in the OpenAPI document
// (FOL-199, 16 Nov 2026). The hosted fuzz run (Schemathesis) fails on a
// status the document does not list, and each run found one more — a 409
// here, a 202 there — until they were listed together. This sweep reads each
// app/v1/**/route.ts for the statuses it writes (`status: NNN`,
// `refuse(…, NNN)`) and fails on one that no method of that path documents,
// so a new one is caught here, not by the next fuzz run.
//
// 5xx are left out: the fuzz reports a server error whatever the document
// says. Add a status to EXTRA_STATUSES in server/openapi.ts ("METHOD path",
// or "* path" for each method).
//
//   node --import ./tests/register.mjs --test tests/status-coverage.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

process.env.FOLDRUN_DATA ??= fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-status-coverage-"));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { openapiDocument } = await import("../server/openapi.ts");

type Doc = { paths: Record<string, Record<string, { responses?: Record<string, unknown> }>> };

/** The status literals an expression can evaluate to: a number literal,
 *  each branch of a conditional (never its condition), either side of
 *  `??` / `||`, and the arguments of a call such as Math.max(400, x). A
 *  comparison is a boolean, never a status, so nothing inside one counts. */
function statusLiterals(node: ts.Node, out: Set<string>): void {
  if (ts.isNumericLiteral(node)) {
    if (/^[1-5]\d{2}$/.test(node.text)) out.add(node.text);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    statusLiterals(node.whenTrue, out);
    statusLiterals(node.whenFalse, out);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    const k = node.operatorToken.kind;
    if (k === ts.SyntaxKind.QuestionQuestionToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.AmpersandAmpersandToken) {
      statusLiterals(node.left, out);
      statusLiterals(node.right, out);
    }
    return; // a comparison or arithmetic: no status of its own
  }
  // An inline lookup (`({ gone: 410, busy: 409 })[why]`): its values, never its index.
  if (ts.isElementAccessExpression(node)) return statusLiterals(node.expression, out);
  if (ts.isPropertyAssignment(node)) return statusLiterals(node.initializer, out);
  if (ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return;
  ts.forEachChild(node, (c) => statusLiterals(c, out));
}

/** The statuses a route file writes, read from its source. */
export function statusesIn(src: string): Set<string> {
  const codes = new Set<string>();
  for (const m of src.matchAll(/status:\s*(\d{3})\b/g)) codes.add(m[1]);
  for (const m of src.matchAll(/refuse\([^;]*?,\s*(\d{3})\s*\)/g)) codes.add(m[1]);
  // refuseWith(message, status, extra?, init?), read with TypeScript's own
  // parser: the 426 of the run socket went unseen by the two patterns above
  // and failed the nightly fuzz every night (16 Dec 2026). A named constant
  // is not read.
  const file = ts.createSourceFile("route.ts", src, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const visit = (node: ts.Node): void => {
    const callee = ts.isCallExpression(node) ? node.expression : null;
    const name = callee && (ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null);
    if (ts.isCallExpression(node) && name === "refuseWith" && node.arguments[1]) {
      statusLiterals(node.arguments[1], codes);
    }
    // throw new ApiError(message, status): errorResponse answers that status.
    // Unread, it left 404s and 409s for the nightly fuzz to find one by one
    // (19 to 23 Dec 2026).
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "ApiError" && node.arguments?.[1]) {
      statusLiterals(node.arguments[1], codes);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return codes;
}

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) routeFiles(p, out);
    else if (e.name === "route.ts") out.push(p);
  }
  return out;
}

test("the sweep reads the statuses a route writes", () => {
  const src = 'return refuse("taken", 409);\nreturn NextResponse.json(x, { status: 202 });\n// status 418 in a comment is not one';
  assert.deepEqual([...statusesIn(src)].sort(), ["202", "409"]);
});

test("the sweep reads an ApiError's status", () => {
  const src = 'throw new ApiError(`no (${a}, 418) here`, 404);\nif (halt) throw new ApiError("paused", x === 417 ? 409 : 423);\nnew ApiError("no status");';
  assert.deepEqual([...statusesIn(src)].sort(), ["404", "409", "423"]);
});

test("the sweep reads refuseWith's status past a message with commas, lines and templates", () => {
  const src = [
    'return refuseWith(`open it, here ${a ? `(${b}, c)` : ""}`, 426, socketHowTo(), { headers: { upgrade: "websocket" } });',
    'return refuseWith(\n  x.length\n    ? "one, two"\n    : `three ${y}`,\n  409,\n  { ok: false },\n);',
    'return refuseWith(err.message, err.reason === "unverified, 404" ? 403 : 502, { code });',
    "return refuseWith(NAME_TAKEN, status, { code: 418 });",
    "return refuseWith(msg, upstream.status === 418 ? 409 : 400, extra);",
    "return refuseWith(msg, err?.status === 417 ? 404 : 410, extra);",
    "return refuseWith(msg, Math.max(401, err?.status ?? 0));",
    "return api.refuseWith(msg, 413);",
    "return refuseWith(msg, ({ missing: 405, busy: 422, 499: 400 } as const)[reason]);",
  ].join("\n");
  assert.deepEqual([...statusesIn(src)].sort(), ["400", "401", "403", "404", "405", "409", "410", "413", "422", "426", "502"]);
});

test("every status a route returns on purpose is in the OpenAPI document", () => {
  const doc = openapiDocument() as Doc;
  const files = routeFiles(path.join(root, "app/v1"));
  assert.ok(files.length > 100, `only ${files.length} route files found`);
  const missing: string[] = [];
  let read = 0;
  for (const f of files) {
    const api = "/" + path.relative(path.join(root, "app"), path.dirname(f)).split(path.sep).join("/")
      .replace(/\[\.\.\.(\w+)\]/g, "{$1}").replace(/\[(\w+)\]/g, "{$1}")
      // The folders keep the old names; the document says project and organization.
      .replace("{workspace}", "{project}").replace("{tenant}", "{organization}");
    const ops = doc.paths[api];
    if (!ops) continue; // a route the document leaves out on purpose (openapi.test.ts owns that)
    read += 1;
    const documented = new Set(Object.values(ops).flatMap((op) => Object.keys(op.responses ?? {})));
    const gaps = [...statusesIn(fs.readFileSync(f, "utf8"))].filter((c) => !c.startsWith("5") && !documented.has(c));
    if (gaps.length) missing.push(`${api} returns ${gaps.join(", ")} — add it to EXTRA_STATUSES in server/openapi.ts`);
  }
  assert.deepEqual(missing, []);
  // A rename left every project route unmatched, and so unread, from 18 to 24 Dec 2026.
  assert.ok(read > files.length * 0.8, `only ${read} of ${files.length} route files were matched to the document`);
});

test("an MCP notification's 202 has no body; an eval run's 202 has its own", () => {
  const doc = openapiDocument() as Doc & { paths: Record<string, Record<string, { responses: Record<string, { content?: unknown }> }>> };
  assert.equal(doc.paths["/v1/mcp"].post.responses["202"].content, undefined);
  assert.ok(doc.paths["/v1/projects/{project}/evals/{evalName}/run"].post.responses["202"].content);
});

test("a 416 (Range outside the file) is documented with no body, as the routes send it", () => {
  const doc = openapiDocument() as Doc & { paths: Record<string, Record<string, { responses: Record<string, { content?: unknown; $ref?: string }> }>> };
  for (const p of ["/v1/projects/{project}/storage/download", "/v1/projects/{project}/runs/{runId}/archive"]) {
    const r = doc.paths[p].get.responses["416"];
    assert.ok(r && r.content === undefined && r.$ref === undefined, `${p}: ${JSON.stringify(r)}`);
  }
});

test("a 206 (part of a file) is documented with the file's bytes as its body", () => {
  const doc = openapiDocument() as Doc & { paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, unknown> }> }>> };
  for (const p of ["/v1/projects/{project}/storage/download", "/v1/projects/{project}/runs/{runId}/archive"]) {
    assert.ok(doc.paths[p].get.responses["206"].content?.["*/*"], p);
  }
});
