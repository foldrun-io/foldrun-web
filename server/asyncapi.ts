// The AsyncAPI 3.0 document served at /v1/asyncapi.json (FOL-683): every
// event foldrun sends, so a receiver is generated the way a REST client is
// generated from /v1/openapi.json.
//
// Two channels, one per kind of destination: a project's `notify:` url, and
// an account's webhook subscription (POST /v1/webhooks). One message per
// event, from core's one list (webhook-events.ts); headers and bodies from
// server/webhook-spec.ts, which the OpenAPI document's `webhooks` reads too.
// The receiver is the server here: foldrun is the client that POSTs to it.
// tests/asyncapi.test.ts validates the document with the official parser.

import { CURRENT_API_VERSION } from "./api-version.ts";
import {
  eventsForSpec,
  headersSchema,
  noticeBodySchema,
  notifyHeaders,
  RECEIVER_RULE,
  runBodySchema,
  subscriptionHeaders,
  testBodySchema,
} from "./webhook-spec.ts";

type Json = Record<string, unknown>;

/** An AsyncAPI component name: letters, digits, `.`, `_`, `-`. */
const id = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

export function asyncapiDocument(origin?: string): Json {
  const events = eventsForSpec();
  const messages: Json = {};
  for (const kind of ["notify", "subscription"] as const) {
    for (const e of events) {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      // A run event may also come as a notice (a connection that needs
      // reconnecting is `failed`, with no run): either body (Codex review).
      const payload = e.body === "run" ? { anyOf: [ref(`${kind}RunBody`), ref("noticeBody")] } : ref(e.body === "notice" ? "noticeBody" : "testBody");
      messages[id(`${kind}.${e.name}`)] = {
        name: e.name,
        title: e.name,
        summary: e.about,
        contentType: "application/json",
        // The kind's headers, with X-Foldrun-Event fixed to this event: two
        // events that share a body are still two contracts (Codex review).
        headers: {
          allOf: [{ $ref: `#/components/schemas/${kind}Headers` }, { type: "object", properties: { "X-Foldrun-Event": { const: e.name } }, required: ["X-Foldrun-Event"] }],
        },
        payload,
        bindings: { http: { bindingVersion: "0.3.0" } },
      };
    }
  }
  const refs = (kind: string) => Object.fromEntries(events.map((e) => [id(e.name), { $ref: `#/components/messages/${id(`${kind}.${e.name}`)}` }]));
  const channelMessages = (kind: string) => Object.fromEntries(events.map((e) => [id(e.name), { $ref: `#/channels/${kind}/messages/${id(e.name)}` }]));
  const post = { http: { method: "POST", bindingVersion: "0.3.0" } };
  return {
    asyncapi: "3.0.0",
    id: "urn:foldrun:webhooks",
    info: {
      title: "foldrun webhooks",
      version: CURRENT_API_VERSION,
      description:
        "Every event foldrun POSTs out: to a project's `notify:` url (docs/notifications.md), and to an account's webhook subscriptions " +
        "(`POST /v1/webhooks`). Each delivery has an id (`X-Foldrun-Delivery`, also `webhook-id`) that stays the same on every attempt and " +
        `redelivery: dedupe on it. ${RECEIVER_RULE()} Signed to the Standard Webhooks spec (https://www.standardwebhooks.com): a ` +
        "subscription always, with its own secret; a notify: webhook when it names a `signing_secret:`. Header names are written here in " +
        "their canonical case (`X-Foldrun-Event`); on the wire they arrive lower-cased, and HTTP compares them without case: map the names " +
        "case-insensitively before validating a header object against these schemas. The REST API is described at " +
        `${origin ?? ""}/v1/openapi.json.`,
      externalDocs: { description: "Notifications", url: "https://docs.foldrun.io/notifications" },
    },
    defaultContentType: "application/json",
    servers: {
      receiver: {
        host: "{host}",
        protocol: "https",
        description: "Your receiver: the url in a project's notify:, or a subscription's url. foldrun is the client that POSTs to it.",
        variables: { host: { description: "your receiver's host", default: "receiver.example.com" } },
      },
    },
    channels: {
      notify: {
        address: null,
        title: "A project's notify: webhook",
        description: "The url a project's (or the account's) AGENTS.md names in `notify:`, for the events its `events:` lists.",
        servers: [{ $ref: "#/servers/receiver" }],
        messages: refs("notify"),
      },
      subscription: {
        address: null,
        title: "An account's webhook subscription",
        description:
          "The url of a subscription made with POST /v1/webhooks, for the events it lists (`*` for all but test; `asking` for an agent's questions), " +
          "from every workspace or the ones it names. The body is notify:'s, without approve and reject links.",
        servers: [{ $ref: "#/servers/receiver" }],
        messages: refs("subscription"),
      },
    },
    operations: {
      sendNotify: {
        action: "send",
        title: "foldrun POSTs a notify: event",
        channel: { $ref: "#/channels/notify" },
        messages: Object.values(channelMessages("notify")),
        bindings: post,
      },
      sendSubscription: {
        action: "send",
        title: "foldrun POSTs an event to a subscription",
        channel: { $ref: "#/channels/subscription" },
        messages: Object.values(channelMessages("subscription")),
        bindings: post,
      },
    },
    components: {
      schemas: {
        notifyHeaders: headersSchema(notifyHeaders()),
        subscriptionHeaders: headersSchema(subscriptionHeaders()),
        notifyRunBody: runBodySchema({ links: true }),
        subscriptionRunBody: runBodySchema({ links: false }),
        noticeBody: noticeBodySchema(),
        testBody: testBodySchema(),
      },
      messages,
    },
  };
}
