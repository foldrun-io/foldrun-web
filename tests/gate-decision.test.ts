// The approvals banner dropped a refused decision: a 403 (a viewer, the person
// who started the run, one not named in approvers:) and a failed request left
// the row as it was, saying nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sendGateDecision } from "../components/gate-decision.ts";
import { RowRefusal } from "../components/pending-approvals.tsx";

async function decide(answer: () => Response) {
  const was = globalThis.fetch;
  globalThis.fetch = (async () => answer()) as typeof fetch;
  try {
    return await sendGateDecision("/v1/projects/desk/runs/r1/approve", "acme", { decision: "approve", gate: "hg-1", at: 0 });
  } finally {
    globalThis.fetch = was;
  }
}

test("a refused decision says why, whatever shape the refusal has", async () => {
  assert.equal(await decide(() => Response.json({ error: { message: "you started this run" } }, { status: 403 })), "That gate was not decided: you started this run");
  assert.equal(await decide(() => Response.json({ error: "your role (viewer) cannot approve" }, { status: 403 })), "That gate was not decided: your role (viewer) cannot approve");
  assert.equal(await decide(() => new Response("bad gateway", { status: 502 })), "That gate was not decided: 502");
  assert.equal(await decide(() => { throw new TypeError("Failed to fetch"); }), "That gate was not decided: Failed to fetch");
});

test("a decision made here, or already made elsewhere, closes the gate", async () => {
  assert.equal(await decide(() => Response.json({ ok: true })), null);
  assert.equal(await decide(() => Response.json({ error: "answered" }, { status: 409 })), null);
});

test("the banner's gate row shows the refusal", () => {
  const why = "That gate was not decided: you started this run";
  assert.equal(renderToStaticMarkup(createElement(RowRefusal, { why })), `<span role="alert" class="basis-full text-xs text-danger">${why}</span>`);
  assert.equal(renderToStaticMarkup(createElement(RowRefusal, {})), "");
  const banner = fs.readFileSync(new URL("../components/pending-approvals.tsx", import.meta.url), "utf8");
  assert.match(banner, /<RowRefusal why=\{gateError\[openingKey\(g\)\]\} \/>/);
});
