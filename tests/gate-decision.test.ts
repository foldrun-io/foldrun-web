// The approvals banner dropped a refused decision: a 403 (a viewer, the person
// who started the run, one not named in approvers:) and a failed request left
// the row as it was, saying nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sendGateDecision } from "../components/gate-decision.ts";
import { GateActions } from "../components/gate-actions.tsx";
import { GateRowActions, gatesTitle, RowRefusal } from "../components/pending-approvals.tsx";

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

// Who is offered what: a question is answered, an approval of a run the
// reader started is someone else's, and only the rest is Approve or Reject.
const buttons = (html: string) => [...html.matchAll(/<(button|a)\b[^>]*>(.*?)<\/\1>/g)].map((m) => m[2].replace(/<[^>]*>/g, ""));
const page = (asks: "answer" | "approval", startedByViewer: boolean, answered = true) =>
  renderToStaticMarkup(createElement(GateActions, { asks, startedByViewer, answered, busy: false, onDecide: () => {} }));

test("the run page offers Answer on a question, to its starter too, and nothing beside it", () => {
  assert.deepEqual(buttons(page("answer", true)), ["Answer"]);
  assert.deepEqual(buttons(page("answer", false)), ["Answer"]);
  assert.match(page("answer", false, false), /disabled=""/, "nothing typed yet");
});

test("the run page never offers a starter the approval the server refuses, and says why", () => {
  assert.deepEqual(buttons(page("approval", true)), ["Reject"]);
  assert.match(page("approval", true), /someone else must approve this/);
  assert.deepEqual(buttons(page("approval", false)), ["Reject", "Approve"]);
  assert.doesNotMatch(page("approval", false), /someone else/);
});

test("the banner's rows and headline follow the same rule", () => {
  const row = (gate: object) => buttons(renderToStaticMarkup(createElement(GateRowActions, { gate: { asked: false, ...gate }, href: "/r", busy: false, onDecide: () => {} })));
  assert.deepEqual(row({}), ["Approve", "Reject", "Review →"]);
  assert.deepEqual(row({ asked: true }), ["Answer →"]);
  assert.deepEqual(row({ needsSecondPerson: true }), ["Reject", "Review →"]);
  assert.equal(gatesTitle([{ asked: false }], 1), "A run is waiting for your approval");
  assert.equal(gatesTitle([{ asked: true }], 1), "A run is waiting for your answer");
  assert.equal(gatesTitle([{ asked: false, needsSecondPerson: true }], 1), "A run you started is waiting for someone else to approve it");
  assert.equal(gatesTitle([{ asked: true }, { asked: false }], 2), "2 gates are waiting");
});
