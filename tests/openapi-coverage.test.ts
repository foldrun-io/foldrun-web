// Every API operation documents its request and its answer (30 Oct 2026).
// Before, 182 of 215 answered with "JSON, see the docs": a client generated
// from the spec had to guess, and the API guard — which compares documented
// fields between releases — could not see a field disappear. A new route now
// fails here until its group's file in server/openapi-shapes/ describes it,
// or says in a sentence why it cannot (a file download, a redirect).
//
//   node --import ./tests/register.mjs --test tests/openapi-coverage.test.ts

import test from "node:test";
import assert from "node:assert/strict";

const { SHAPES, documentedOperations, openapiDocument } = await import("../server/openapi.ts");

const WRITES = new Set(["POST", "PUT", "PATCH"]);

test("batch operations describe account refusals, submission parameters and retry behavior", () => {
  type Op = { description: string; parameters: { name: string; in: string; required?: boolean; schema: { type: string } }[]; responses: Record<string, unknown> };
  const doc = openapiDocument(undefined, "https://gateway.example.test") as { info: { description: string }; paths: Record<string, Record<string, Op>> };
  const base = "/v1/messages/batches";
  const submission = doc.paths[base].post;
  assert.match(doc.info.description, /Idempotency-Key[^.]*where listed/i);
  assert.match(submission.description, /ignores `Idempotency-Key`.*another batch/i);
  for (const [path, ops] of Object.entries(doc.paths).filter(([path]) => path.startsWith(base))) {
    for (const [method, op] of Object.entries(ops)) {
      assert.ok(op.responses["423"], `${method} ${path}`);
      assert.equal(Boolean(op.responses["402"]), op === submission);
      const headers = op.parameters.filter(p => p.in === "header");
      assert.deepEqual(headers.map(h => h.name).sort(), op === submission ? ["anthropic-beta", "anthropic-workspace-id", "foldrun-server-tools", "x-foldrun-customer"] : []);
      const beta = op.parameters.find(p => p.in === "query" && p.name === "beta");
      assert.equal(beta?.schema.type, op === submission ? "boolean" : undefined);
      assert.ok(!beta?.required);
      for (const h of headers) {
        assert.equal(h.schema.type, "string");
        assert.ok(!h.required, h.name);
      }
    }
  }
});

test("live discovery, session JPEGs, reconnect cursors and input throttling are documented", () => {
  type Reply = { $ref?: string; description: string; headers: Record<string, unknown>; content: Record<string, unknown> };
  type Op = { responses: Record<string, Reply> };
  const doc = openapiDocument() as unknown as { paths: Record<string, Record<string, Op>>; components: { responses: Record<string, Reply> } };
  const live = "/v1/projects/{project}/runs/{runId}/live";
  const ok = doc.paths[live].get.responses["200"];
  assert.ok(ok.content["application/json"] && ok.content["image/jpeg"]);
  for (const name of ["Session", "Generation", "Attempt", "Step", "Heartbeat-At"]) assert.ok(ok.headers["X-Foldrun-Live-" + name]);
  for (const name of ["engine", "version", "fallback-reason"]) assert.ok(ok.headers["x-live-" + name]);
  const discovery = ok.content["application/json"] as { schema: { properties: Record<string, unknown> } };
  for (const field of ["agents", "sessions", "browsers"]) assert.ok(discovery.schema.properties[field]);
  const sse = doc.paths[live + "/stream"].get.responses["200"].description;
  for (const field of ["sessionId-or-agent", "suspend", "attempt", "step", "heartbeatAt", "browser.launch", "jpegDigest", "frameId", "pageEpoch", "viewport", "contentRect"]) assert.ok(sse.includes(field));
  const ref = doc.paths[live + "/input"].post.responses["429"].$ref!;
  const limit = doc.components.responses[ref.split("/").at(-1)!];
  assert.ok(limit.headers["Retry-After"]);
  assert.match(JSON.stringify(limit.content), /RateLimited.*busy/);
});

test("flow PATCH documents queued as an optional boolean", () => {
  type ResponseSchema = { properties: Record<string, { type: string }>; required?: string[] };
  const schema = SHAPES["PATCH /v1/projects/{project}/flows/{flow}"].response as ResponseSchema;
  assert.equal(schema.properties.queued?.type, "boolean");
  assert.ok(!schema.required?.includes("queued"));
});

test("every operation has a response schema, or a reason it has none", () => {
  const missing = documentedOperations().filter((op) => {
    const s = SHAPES[op];
    return !s || !(s.response || s.media || s.status === "204" || s.status?.startsWith("3") || (s.emptyOk && s.emptyOk.length > 15) || (s.noResponse && s.noResponse.length > 15));
  });
  assert.deepEqual(missing, [], "describe the answer in server/openapi-shapes/<group>.ts (response, media, status or emptyOk), or give noResponse a reason");
});

test("every write has a request schema, or a reason it takes no body", () => {
  const missing = documentedOperations().filter((op) => {
    if (!WRITES.has(op.split(" ")[0])) return false;
    const s = SHAPES[op];
    return !s || !(s.body || s.bodyMedia?.type || (s.noBody && s.noBody.length > 15));
  });
  assert.deepEqual(missing, [], "describe the body in server/openapi-shapes/<group>.ts, or give noBody a reason");
});

test("no shape documents an operation the server does not serve", () => {
  const served = new Set(documentedOperations());
  // Billing's routes are absent from a build without billing, not gone.
  const stray = Object.keys(SHAPES).filter((op) => !served.has(op) && !/ \/v1\/billing(\/|$)/.test(op));
  assert.deepEqual(stray, [], "a shape for a route that does not exist — fix its key (METHOD /v1/path/{param})");
});

test("the document still builds, with a success response on every operation", () => {
  const doc = openapiDocument() as { paths: Record<string, Record<string, { responses: Record<string, unknown> }>> };
  for (const [p, item] of Object.entries(doc.paths)) {
    for (const [m, op] of Object.entries(item)) {
      assert.ok(Object.keys(op.responses).some((c) => /^2|^3/.test(c)), `${m.toUpperCase()} ${p} has no success response`);
    }
  }
});

test("the webhooks foldrun sends are in the document, with the Standard Webhooks headers", () => {
  const doc = openapiDocument() as unknown as { webhooks: Record<string, { post: { parameters: { name: string }[] } }> };
  const names = doc.webhooks.runNotification.post.parameters.map((p) => p.name);
  for (const h of ["webhook-id", "webhook-timestamp", "webhook-signature", "X-Foldrun-Delivery"]) assert.ok(names.includes(h), h);
});

test("what the nightly fuzz checks: an SSE stream is described event by event, an empty success has no body, and promote's 409 is listed", () => {
  type Op = { responses: Record<string, { content?: Record<string, { schema?: { type?: string; properties?: Record<string, unknown> } }> }> };
  const doc = openapiDocument() as unknown as { paths: Record<string, Record<string, Op>> };
  const stream = doc.paths["/v1/projects/{project}/runs/{runId}/stream"].get.responses["200"].content!["text/event-stream"].schema!;
  assert.equal(stream.type, "object", "Schemathesis checks each event ({ event, data, id }), not one binary body (ST108)");
  assert.ok(stream.properties?.data && stream.properties?.event && stream.properties?.id);
  assert.equal(doc.paths["/v1/mcp/oauth/revoke"].post.responses["200"].content, undefined, "RFC 7009: 200 with an empty body, no Content-Type (ST104, ST109)");
  assert.ok(doc.paths["/v1/projects/{project}/runs/{runId}/promote"].post.responses["409"], "a run with no task on record (ST103)");
});

test("vocabulary describes private skill policies for each owning agent", () => {
  type Property = { type: string; items: Property; properties: Record<string, Property> };
  const schema = SHAPES["GET /v1/projects/{project}/vocabulary"].response as Property;
  const scopes = schema.properties.agentLocal;
  assert.equal(scopes.type, "array");
  const owner = scopes.items.properties;
  assert.equal(owner.agent.type, "string");
  assert.ok(!("scripts" in owner));
  assert.ok(!("scripts" in schema.properties));
  const policy = owner.skills.items.properties;
  assert.equal(policy.name.type, "string");
  assert.equal(policy.modelMayStart.type, "boolean");
});

test("vocabulary documents paths as a partial completion list", () => {
  const schema = SHAPES["GET /v1/projects/{project}/vocabulary"].response as {
    properties: Record<string, { description?: string }>;
  };
  assert.match(schema.properties.paths.description ?? "", /partial completion list/);
  assert.equal(schema.properties.complete, undefined);
});

test("OpenAPI parsed flow steps expose retry settings and draft responses expose files", () => {
  type Schema = { type?: string; properties: Record<string, Schema>; items?: Schema };
  type Op = { responses: Record<string, { content: Record<string, { schema: Schema }> }> };
  const doc = openapiDocument() as unknown as { paths: Record<string, Record<string, Op>> };
  const response = (path: string, method: string) => doc.paths[path][method].responses["200"].content["application/json"].schema;
  const edited = response("/v1/projects/{project}/flows/{flow}", "patch");
  const line = edited.properties.flow.properties.agents.items!.properties;
  assert.equal(line.model, undefined);
  assert.equal(line.effort, undefined);
  assert.equal(line.retryModels.type, "array");
  assert.equal(line.retryModels.items?.type, "string");
  assert.equal(line.retryEffort.type, "string");
  assert.equal(line.run.type, "string");
  const draft = response("/v1/projects/{project}/flows/draft", "post");
  assert.equal(draft.properties.files.items?.properties.content.type, "string");
  assert.equal(draft.properties.flow, undefined);
});

test("OpenAPI flow PATCH options expose legacy model and effort as null-only clears", () => {
  type Schema = { type?: string; properties: Record<string, Schema>; items?: Schema };
  const body = SHAPES["PATCH /v1/projects/{project}/flows/{flow}"].body as Schema;
  const fields = body.properties;
  for (const options of [fields.options, fields.edit.properties.set, fields.edits.items!.properties.set]) {
    assert.equal(options.properties.model.type, "null");
    assert.equal(options.properties.effort.type, "null");
  }
});

test("source DELETE documents the query path and the optional legacy JSON body", () => {
  const { paths } = openapiDocument(undefined, "https://gateway.example.test") as {
    paths: Record<string, { delete: { parameters: { name: string; in: string; required?: boolean }[]; requestBody: { required: boolean; content: Record<string, { schema: { required: string[] } }> } } }>;
  };
  const op = paths["/v1/projects/{project}/source"].delete;
  assert.equal(op.parameters.find(p => p.in === "query" && p.name === "path")?.required, false);
  assert.equal(op.requestBody.required, false);
  assert.deepEqual(op.requestBody.content["application/json"].schema.required, ["path"]);
});

test("project move operations document browser sessions and CLI sign-ins", () => {
  const doc = openapiDocument() as {
    paths: Record<string, Record<string, { security: unknown[]; responses: Record<string, unknown> }>>;
    components: { securitySchemes: Record<string, { type: string; scheme?: string; in?: string }> };
  };
  const move = "/v1/projects/{project}/move";
  for (const op of [doc.paths[move].post, doc.paths[move + "/targets"].get]) {
    assert.deepEqual(op.security, [{ session: [] }, { cliLogin: [] }]);
    assert.ok(op.responses["412"]);
  }
  assert.equal(doc.components.securitySchemes.cliLogin.scheme, "bearer");
  assert.equal(doc.components.securitySchemes.session.in, "cookie");
});

test("answer requests require guidance or an affirmative handback", () => {
  const body = SHAPES["POST /v1/projects/{project}/runs/{runId}/answer"].body!;
  assert.deepEqual(body.required, ["question"]);
  assert.deepEqual(body.anyOf, [
    { required: ["answer"], properties: { answer: { pattern: "\\S" } } },
    { required: ["handback"], properties: { handback: { const: true } } },
  ]);
});
