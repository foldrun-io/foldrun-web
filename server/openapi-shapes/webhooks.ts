// OpenAPI request/response schemas: the account's webhook subscriptions
// (app/v1/webhooks, FOL-683) and the AsyncAPI document (/v1/asyncapi.json).

import { type Schema, type Shape, obj, str, bool, int } from "./kit.ts";
import { Delivery, WebhookAttempt } from "./workspace-b.ts";

const nullable = (s: Schema): Schema => ({ ...s, type: [s.type as string, "null"] });
const arr = (items: Schema, description?: string): Schema => ({ type: "array", items, ...(description ? { description } : {}) });

const SubEndpoint = obj({
  failingSince: nullable(str("when its current run of failed deliveries began")),
  lastSuccessAt: nullable(str()),
  lastFailureAt: nullable(str()),
  disabledAt: nullable(str("switched off by foldrun after days of failures; an accepted test or redelivery turns it back on")),
  disabledReason: nullable(str()),
});

/** platform webhook-subscriptions.ts Subscription, with its endpoint. */
const Subscription = obj(
  {
    id: str("whs_…"),
    tenant: str(),
    url: str("where each event is POSTed"),
    events: arr(str(), "event names (GET /v1/webhooks lists them), asking, or *"),
    workspaces: nullable(arr(str(), "only events from these projects; null: every project")),
    description: nullable(str()),
    secretHint: str("the secret's first characters (whsec_AbCd…), to tell two apart; the secret itself is shown once"),
    enabled: { ...bool, description: "false: turned off by a person — no new deliveries, pending ones skipped" },
    createdBy: nullable(str()),
    createdAt: str(),
    updatedAt: str(),
    endpoint: SubEndpoint,
  },
  ["id", "url", "events", "workspaces", "secretHint", "enabled", "endpoint"],
);

const Secret = str("the signing secret, whsec_<base64 of 32 bytes> (Standard Webhooks); shown in this answer only — store it now");

const SubDelivery: Schema = { ...Delivery, properties: { ...(Delivery.properties as Record<string, Schema>), subscription: str("the subscription it is for"), workspace: str("the project the event came from; \"\" for a test") } };

const writeBody = (partial: boolean): Schema => ({
  ...obj(
    {
      url: str("https (on the platform); never a private address, nor a user or password in it"),
      events: arr(str(), "at least one: an event name, asking (an agent's questions), or * (every event but test)"),
      workspaces: nullable(arr(str(), partial ? "project names; null: every project; absent: unchanged" : "project names; null or absent: every project")),
      description: nullable(str("up to 200 characters")),
      ...(partial
        ? {
            enabled: { ...bool, description: "false stops new deliveries; a retry that comes due while it is off is skipped" },
            rotateSecret: { ...bool, description: "true: a new secret, shown in this answer only; the old one stops at once" },
          }
        : {}),
    },
    partial ? [] : ["url", "events"],
  ),
  additionalProperties: false,
});

export const SHAPES: Record<string, Shape> = {
  "GET /v1/asyncapi.json": {
    response: { ...obj({ asyncapi: str("3.0.0"), info: { type: "object", additionalProperties: true }, channels: { type: "object", additionalProperties: true }, operations: { type: "object", additionalProperties: true }, components: { type: "object", additionalProperties: true } }), additionalProperties: true, description: "this document: every webhook foldrun sends" },
  },
  "GET /v1/webhooks": {
    response: obj({
      subscriptions: arr(Subscription, "oldest first"),
      events: arr(obj({ name: str(), about: str() }), "the events a subscription may list"),
      max: { ...int, description: "subscriptions an organization may have" },
    }),
  },
  "POST /v1/webhooks": {
    status: "201",
    body: writeBody(false),
    response: obj({ subscription: Subscription, secret: nullable({ ...Secret, description: `${Secret.description}. null on an Idempotency-Key replay: the secret is never kept for one (rotate it if it was lost)` }) }, ["subscription", "secret"]),
  },
  "GET /v1/webhooks/{id}": { response: obj({ subscription: Subscription }) },
  "PATCH /v1/webhooks/{id}": {
    body: writeBody(true),
    response: obj({ subscription: Subscription, secret: { ...Secret, description: "only when rotateSecret was true" } }, ["subscription"]),
  },
  "DELETE /v1/webhooks/{id}": { response: obj({ deleted: { ...bool, description: "true; its deliveries went with it" } }) },
  "POST /v1/webhooks/{id}/test": {
    noBody: "It sends one test event to the subscription named in the path; there is nothing to choose.",
    response: obj({
      ok: { ...bool, description: "the receiver took it; 200 either way" },
      deliveryId: str(),
      statusCode: nullable(int),
      detail: str("the receiver's words or the error"),
      delivery: nullable(SubDelivery),
    }, ["ok", "deliveryId"]),
  },
  "GET /v1/webhooks/{id}/deliveries": {
    query: [
      { name: "status", description: "pending | delivered | failed | skipped" },
      { name: "event", description: "only deliveries of this event" },
      { name: "limit", description: "default 50, 1–200" },
      { name: "offset", description: "default 0" },
    ],
    response: obj({
      deliveries: arr(SubDelivery, "newest first"),
      total: { ...int, description: "how many the filter matches, for paging" },
      limit: int,
      offset: int,
      endpoint: SubEndpoint,
    }),
  },
  "POST /v1/webhooks/{id}/deliveries/{delivery}/redeliver": {
    noBody: "The delivery is named in the path; it is sent again with its own id and body.",
    response: obj({
      ok: { ...bool, description: "the receiver took it; 200 either way" },
      attempt: nullable({ ...WebhookAttempt, description: "the attempt just made" }),
      delivery: nullable({ ...SubDelivery, description: "null on an Idempotency-Key replay" }),
    }),
  },
};
