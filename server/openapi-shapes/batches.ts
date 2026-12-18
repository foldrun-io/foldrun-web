import { arr, bool, int, obj, str, type Schema, type Shape } from "./kit.ts";
import { V1_BATCH_ROUTES } from "../v1-path.ts";

const base = "/v1/messages/batches";
const id = { type: "string", pattern: "^msgbatch_[a-zA-Z0-9_-]+$" };
const nullableId = { ...id, type: ["string", "null"] };
const date = { type: "string", format: "date-time" };
const nullableDate = { ...date, type: ["string", "null"] };
const count = { ...int, minimum: 0 };
const counts = { processing: count, succeeded: count, errored: count, canceled: count, expired: count };
const fields = {
  id, type: { const: "message_batch" },
  processing_status: { type: "string", enum: ["in_progress", "canceling", "ended"] },
  request_counts: obj(counts, Object.keys(counts)),
  created_at: date, ended_at: nullableDate, expires_at: date, cancel_initiated_at: nullableDate, archived_at: nullableDate,
  results_url: { type: ["string", "null"], format: "uri" },
};
const batch = obj(fields, Object.keys(fields));
const customId = { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$", description: "Unique within this batch" };
const params = obj({
  model: str(), max_tokens: { ...int, minimum: 1 },
  messages: arr(obj({ role: { enum: ["user", "assistant"] }, content: { oneOf: [str(), arr({ type: "object" })] } }, ["role", "content"])),
  stream: { const: false },
}, ["model", "max_tokens", "messages"]);

const resultLine = obj({
  custom_id: customId,
  result: { oneOf: [
    obj({ type: { const: "succeeded" }, message: obj({ type: { const: "message" }, content: arr({ type: "object" }) }, ["type", "content"]) }, ["type", "message"]),
    obj({ type: { const: "errored" }, error: { $ref: "#/components/schemas/AnthropicError" } }, ["type", "error"]),
    obj({ type: { enum: ["canceled", "expired"] } }, ["type"]),
  ] },
}, ["custom_id", "result"]);

type Operation = Shape & { summary: string; description?: string; errors: number[] };
export const BATCH_SHAPES: Record<string, Operation> = {
  [`GET ${base}`]: {
    summary: "List the organization's message batches, newest first", errors: [400, 404],
    query: [
      { name: "limit", description: "Page size", schema: { ...int, minimum: 1, maximum: 1000, default: 20 } },
      { name: "before_id", description: "Newer than this batch. Use at most one cursor.", schema: id },
      { name: "after_id", description: "Older than this batch. Use at most one cursor.", schema: id },
    ],
    response: obj({ data: arr(batch), has_more: bool, first_id: nullableId, last_id: nullableId }, ["data", "has_more", "first_id", "last_id"]),
  },
  [`POST ${base}`]: {
    summary: "Submit Messages requests at the same rates as direct calls", errors: [400, 402, 413],
    description: "Batch submission ignores `Idempotency-Key`. Retrying an accepted submission creates another batch.",
    query: [{ name: "beta", description: "Pass the Anthropic beta query flag to each Messages request.", schema: bool }],
    headers: [
      { name: "anthropic-beta", description: "Anthropic beta features to enable for each Messages request." },
      { name: "foldrun-server-tools", description: "Set to none to disable server tools for every request in the batch." },
      { name: "x-foldrun-customer", description: "End customer ID. Required when the key requires an end customer." },
      { name: "anthropic-workspace-id", description: "Project containing the referenced files. Required for file-backed requests when the key can access multiple projects." },
    ],
    body: obj({ requests: { type: "array", minItems: 1, items: obj({
      custom_id: customId, params: { ...params, description: "Messages parameters. Streaming, speed, fallbacks and async tools are unavailable in batches." },
    }, ["custom_id", "params"]) } }, ["requests"]), response: batch,
  },
  [`GET ${base}/{id}`]: { summary: "Get a message batch", errors: [404], response: batch },
  [`DELETE ${base}/{id}`]: {
    summary: "Delete an ended batch", errors: [400, 404],
    response: obj({ id, type: { const: "message_batch_deleted" } }, ["id", "type"]),
  },
  [`POST ${base}/{id}/cancel`]: {
    summary: "Cancel outstanding requests in a batch", errors: [400, 404], noBody: "The path identifies the batch to cancel.", response: batch,
  },
  [`GET ${base}/{id}/results`]: {
    summary: "Download an ended batch's results", errors: [400, 404],
    media: { type: "application/binary", schema: { type: "string", format: "binary", "x-jsonl-item-schema": resultLine }, description: "JSONL attachment. Each line contains custom_id and result. A succeeded result contains a message, an errored result contains an error, and canceled or expired results contain only their type." },
  },
};

// The gateway authenticates model keys and answers with Anthropic errors.
// The dashboard's version pin, cookie auth and rate headers do not apply.
export function batchPaths(gateway: string) {
  const paths: Record<string, Record<string, Schema>> = {};
  for (const { path, methods } of V1_BATCH_ROUTES) {
    const ops: Record<string, Schema> = {};
    for (const method of methods) {
      const shape = BATCH_SHAPES[`${method} ${path}`];
      const media = shape.media;
      const error = { description: "Gateway refusal", content: { "application/json": { schema: { $ref: "#/components/schemas/AnthropicError" } } } };
      ops[method.toLowerCase()] = {
        operationId: method.toLowerCase() + path.split("/").filter(Boolean).map(s => s.replace(/[{}]/g, "")).map(s => s[0].toUpperCase() + s.slice(1)).join(""),
        summary: shape.summary, tags: ["Message Batches"], security: [{ gatewayKey: [] }, { bearer: [] }],
        ...(shape.description && { description: shape.description }),
        servers: [{ url: gateway }],
        parameters: [
          ...(path.includes("{id}") ? [{ name: "id", in: "path", required: true, schema: id }] : []),
          ...(shape.query ?? []).map(q => ({ ...q, in: "query" })),
          ...(shape.headers ?? []).map(h => ({ ...h, in: "header", schema: str() })),
        ],
        ...(shape.body ? { requestBody: { required: true, content: { "application/json": { schema: shape.body } } } } : {}),
        responses: {
          "200": { description: media?.description ?? "OK", content: { [media?.type ?? "application/json"]: { schema: media?.schema ?? shape.response } } },
          ...Object.fromEntries([...shape.errors, 401, 403, 423, 429, 503].map(status => [status, error])),
        },
      };
    }
    paths[path] = ops;
  }
  return paths;
}
