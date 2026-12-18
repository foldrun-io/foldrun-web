// The webhooks foldrun SENDS, described once (FOL-683): the headers and the
// bodies of a project's `notify:` webhook and of an account's webhook
// subscriptions (POST /v1/webhooks). The OpenAPI document's `webhooks`
// (server/openapi.ts) and the AsyncAPI 3.0 document (server/asyncapi.ts,
// /v1/asyncapi.json) are both built from this file, and the event names from
// core's one list (webhook-events.ts) — so the two descriptions cannot say
// different things, and a new event is described the day it is listed.

import { WEBHOOK_EVENTS, WEBHOOK_EVENT_NAMES } from "@/lib/webhook-events";
import { WEBHOOK_BACKOFF_MS, WEBHOOK_PAYLOAD_VERSION } from "@/lib/notify";
import { type Schema, obj, str } from "./openapi-shapes/kit.ts";

const nullable = (s: Schema): Schema => ({ ...s, type: [s.type as string, "null"] });

/** One header: what it says, and its value's schema. */
export interface HeaderSpec {
  description: string;
  schema: Schema;
  /** Sent on every delivery of this kind (else only when signing is on). */
  always: boolean;
}

const h = (description: string, always = true, schema: Schema = str()): HeaderSpec => ({ description, schema, always });

/** The attempt schedule in words: "at once, then 1m, 5m, 30m, 2h and 6h". */
export function backoffWords(): string {
  const words = WEBHOOK_BACKOFF_MS.slice(1).map((ms) => (ms >= 3600_000 ? `${ms / 3600_000}h` : `${ms / 60_000}m`));
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const eventHeader = () => h(`The event: ${WEBHOOK_EVENT_NAMES.join(" | ")}`, true, { type: "string", enum: [...WEBHOOK_EVENT_NAMES] });

/** Headers on every delivery, notify: and subscription alike. */
function deliveryHeaders(): Record<string, HeaderSpec> {
  return {
    "X-Foldrun-Delivery": h("The delivery's id (dlv_…), the same on every attempt and redelivery — dedupe on it"),
    "X-Foldrun-Event": eventHeader(),
    "X-Foldrun-Attempt": h(`1, 2, … — ${WEBHOOK_BACKOFF_MS.length} attempts: at once, then ${backoffWords()}`),
    "X-Foldrun-Webhook-Version": h(`The body's shape version (today ${WEBHOOK_PAYLOAD_VERSION}); within a version the body only gains fields`),
  };
}

const standard = (always: boolean, keyedBy: string): Record<string, HeaderSpec> => ({
  "webhook-id": h("Standard Webhooks: the delivery's id, the same as X-Foldrun-Delivery", always),
  "webhook-timestamp": h("Standard Webhooks: Unix seconds; refuse one more than five minutes from your clock", always),
  "webhook-signature": h(`Standard Webhooks: v1,<base64 HMAC-SHA256 of \`\${webhook-id}.\${webhook-timestamp}.\${body}\`>, keyed by ${keyedBy}`, always),
});

/** A project's notify: webhook: signed only when it names a signing_secret:. */
export function notifyHeaders(): Record<string, HeaderSpec> {
  return {
    ...standard(false, "the signing_secret: (a whsec_ value is its base64 key). Sent when signing_secret: is set"),
    ...deliveryHeaders(),
    "X-Foldrun-Timestamp": h("foldrun's own scheme, beside the standard one: Unix seconds. Sent when signing_secret: is set", false),
    "X-Foldrun-Signature": h("foldrun's own scheme: sha256=<hex HMAC-SHA256 of `${X-Foldrun-Timestamp}.${body}`>. Sent when signing_secret: is set", false),
    "X-Signature": h("The plain scheme: hex HMAC-SHA256 of the body alone, what a foldrun webhook flow's `signature: hmac` verifies. Sent when signing_secret: is set", false),
  };
}

/** An account subscription's webhook: always signed, with its own secret. */
export function subscriptionHeaders(): Record<string, HeaderSpec> {
  return {
    ...standard(true, "the subscription's secret (whsec_…, shown once when it is made or rotated; its base64 part is the key, as the spec's libraries read it)"),
    ...deliveryHeaders(),
    "X-Foldrun-Subscription": h("The subscription's id (whs_…)"),
  };
}

/** The headers as one JSON Schema object (AsyncAPI's message headers). */
export function headersSchema(headers: Record<string, HeaderSpec>): Schema {
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(headers).map(([name, x]) => [name, { ...x.schema, description: x.description }])),
    required: Object.entries(headers).filter(([, x]) => x.always).map(([name]) => name),
  };
}

/** A run's body: failed, completed, blocked, awaiting-approval. */
export function runBodySchema(opts: { links: boolean }): Schema {
  return obj(
    {
      text: str("One line, what Slack-shaped receivers render"),
      workspace: str(),
      status: str("The run's status (a blocked run is `completed`, sent as event blocked)"),
      runId: str(),
      flow: str(),
      verdict: nullable(str("GOOD | BAD | QUIET | BLOCKED, or null when the summary leads with none")),
      summary: nullable(str()),
      costUsd: { type: "number" },
      startedAt: str(),
      finishedAt: nullable(str()),
      reason: str("question: an agent's question rather than a gate"),
      question: { type: "object", description: "with reason question: { text, options, agent }" },
      ...(opts.links
        ? {
            approveUrl: str("A gate's first waiting step: decides without a login"),
            rejectUrl: str(),
            links: { type: "array", items: obj({ step: { type: "integer" }, agent: str(), approveUrl: str(), rejectUrl: str() }) },
          }
        : {}),
    },
    ["text", "workspace", "status"],
  );
}

/** The other events' body: quarantined, sla, budget, security, room, alert, provider, paused. */
export function noticeBodySchema(): Schema {
  return obj(
    {
      text: str("One line, what Slack-shaped receivers render"),
      workspace: nullable(str("The project; null for an organization-wide notice (a provider, the organization's budget), which only a subscription to every project receives")),
      status: str("The event"),
      summary: str(),
      flow: str(),
      runId: str(),
      asking: { type: "boolean", description: "true on an agent's question (awaiting-approval), to a subscription only" },
    },
    ["text", "workspace", "status", "summary"],
  );
}

/** A test send's body. A subscription's has no workspace (null) and names the subscription. */
export function testBodySchema(): Schema {
  return obj(
    {
      text: str(),
      workspace: nullable(str()),
      status: { type: "string", const: "test" },
      summary: str(),
      subscription: str("The subscription tested (whs_…); absent on a notify: test"),
    },
    ["text", "status", "summary"],
  );
}

/** Which body an event carries. */
export function bodyKindOf(event: string): "run" | "notice" | "test" {
  if (event === "test") return "test";
  return WEBHOOK_EVENTS.find((e) => e.name === event)?.run ? "run" : "notice";
}

/** Every event, its words and its body kind, for both documents. */
export function eventsForSpec(): { name: string; about: string; body: "run" | "notice" | "test" }[] {
  return WEBHOOK_EVENTS.map((e) => ({ name: e.name, about: e.about, body: bodyKindOf(e.name) }));
}

/** Answer within the timeout, or the attempt counts as failed. */
export const RECEIVER_RULE = () =>
  `Answer 2xx within 8 s; anything else is retried at ${backoffWords()}, then the delivery is kept as failed, to be redelivered. A test send is attempted once, never retried.`;
