// /v1/asyncapi.json (FOL-683): an AsyncAPI 3.0 document the official parser
// accepts with no errors, one message per event in core's list on both
// channels, and the headers the senders really set.
//
//   node --test tests/asyncapi.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Parser } from "@asyncapi/parser";
import { asyncapiDocument } from "../server/asyncapi.ts";
import { openapiDocument } from "../server/openapi.ts";
import { WEBHOOK_EVENT_NAMES } from "../../foldrun-core/src/webhook-events.ts";

const doc = asyncapiDocument("https://api.example.test");

test("the official parser validates it with no errors or warnings", async () => {
  const { document, diagnostics } = await new Parser().parse(JSON.stringify(doc));
  const problems = diagnostics.filter((d) => d.severity <= 1);
  assert.deepEqual(problems.map((d) => `${d.path.join(".")}: ${d.message}`), []);
  assert.ok(document, "a document came back");
  assert.equal(document!.version(), "3.0.0");
  assert.deepEqual(document!.channels().all().map((c) => c.id()).sort(), ["notify", "subscription"]);
  assert.equal(document!.operations().all().every((o) => o.action() === "send"), true);
});

test("a broken document is refused by the same check (the test can fail)", async () => {
  const broken = JSON.parse(JSON.stringify(doc));
  broken.operations.sendNotify.channel = { $ref: "#/channels/nowhere" };
  const { diagnostics } = await new Parser().parse(JSON.stringify(broken));
  assert.ok(diagnostics.some((d) => d.severity === 0), "an unresolvable channel is an error");
});

test("every event in core's list is a message on both channels", () => {
  const channels = doc.channels as Record<string, { messages: Record<string, unknown> }>;
  for (const ch of ["notify", "subscription"]) {
    assert.deepEqual(Object.keys(channels[ch].messages).sort(), [...WEBHOOK_EVENT_NAMES].sort(), ch);
  }
});

test("each message fixes its own event in X-Foldrun-Event, so two events with one body stay two contracts", () => {
  const messages = (doc.components as { messages: Record<string, { name: string; headers: { allOf: { properties?: Record<string, { const?: string }> }[] } }> }).messages;
  for (const m of Object.values(messages)) {
    assert.equal(m.headers.allOf[1].properties?.["X-Foldrun-Event"]?.const, m.name);
  }
});

test("the headers are the ones the senders set", () => {
  const schemas = (doc.components as { schemas: Record<string, { properties: Record<string, unknown>; required: string[] }> }).schemas;
  const notify = fs.readFileSync(path.join(import.meta.dirname, "../../foldrun-core/src/notify.ts"), "utf8");
  for (const name of Object.keys(schemas.subscriptionHeaders.properties)) {
    if (name.startsWith("webhook-")) continue; // set by standard-webhooks.ts
    assert.ok(notify.includes(`"${name.toLowerCase()}"`), `notify.ts sets ${name}`);
  }
  assert.ok(schemas.subscriptionHeaders.required.includes("webhook-signature"), "a subscription is always signed");
  assert.ok(!schemas.notifyHeaders.required.includes("webhook-signature"), "notify: is signed only with signing_secret:");
  assert.ok(!("approveUrl" in (schemas.subscriptionRunBody as { properties: object }).properties), "no gate links to a subscription");
});

test("OpenAPI's webhooks are built from the same description", () => {
  const o = openapiDocument() as { webhooks: Record<string, { post: { parameters: { name: string }[] } }> };
  assert.deepEqual(Object.keys(o.webhooks).sort(), ["runNotification", "subscriptionEvent"]);
  const subHeaders = o.webhooks.subscriptionEvent.post.parameters.map((p) => p.name).sort();
  const schemas = (doc.components as { schemas: Record<string, { properties: Record<string, unknown> }> }).schemas;
  assert.deepEqual(subHeaders, Object.keys(schemas.subscriptionHeaders.properties).sort());
});
