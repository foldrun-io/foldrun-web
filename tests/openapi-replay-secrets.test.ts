// A secret answered once (an API key, a client secret, an invite or share
// link) is stored as null for an Idempotency-Key replay (server/idempotency.ts
// secretFields), so a replay answers that field null. Its documented response
// must say so: the fuzz suite found POST /v1/mcp/clients answering
// client_secret: null against a schema that allowed only a string (8 Dec 2026),
// and five more routes were documented the same way.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openapiPath } from "../scripts/gen-openapi.mjs";
import { SHAPES } from "../server/openapi.ts";

function routesWithSecretFields(): { op: string; fields: string[] }[] {
  const out: { op: string; fields: string[] }[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (name === "route.ts") {
        const m = fs.readFileSync(p, "utf8").match(/secretFields:\s*\[([^\]]*)\]/);
        if (!m) continue;
        const url = openapiPath("/" + path.relative("app", path.dirname(p)).split(path.sep).join("/"));
        out.push({ op: `POST ${url}`, fields: [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]!) });
      }
    }
  };
  walk(path.join("app", "v1")); // relative: the test runs from the repo root
  return out;
}

const allowsNull = (s: { type?: unknown; anyOf?: { type?: unknown }[]; oneOf?: { type?: unknown }[] } | undefined) =>
  !!s && ((Array.isArray(s.type) && s.type.includes("null")) || [...(s.anyOf ?? []), ...(s.oneOf ?? [])].some((x) => x.type === "null"));

test("every field a replay answers null is documented as nullable", () => {
  const cwd = process.cwd();
  process.chdir(path.join(import.meta.dirname, ".."));
  try {
    const routes = routesWithSecretFields();
    assert.ok(routes.length >= 9, `found only ${routes.length} routes with secretFields`);
    const wrong: string[] = [];
    for (const { op, fields } of routes) {
      const props = (SHAPES[op]?.response as { properties?: Record<string, never> } | undefined)?.properties;
      assert.ok(props, `${op} has no documented response`);
      for (const f of fields) if (!allowsNull(props[f])) wrong.push(`${op} ${f}`);
    }
    assert.deepEqual(wrong, [], "answered null on a replay but documented as never null");
  } finally {
    process.chdir(cwd);
  }
});
