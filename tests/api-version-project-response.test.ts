import assert from "node:assert/strict";
import test from "node:test";
import { versionedBody, versionedJson } from "../server/api-version.ts";
import { PROJECT_RESPONSE_ROUTES } from "../server/project-response-names.ts";

const current = "2026-12-27";
const previous = "2026-12-26";
const request = (path: string, method: string, version: string) =>
  new Request(`https://api.example${path}`, { method, headers: { "Foldrun-Version": version } });

// A field's value also carries user data with the old names. Only the
// documented path to that value should change.
const value = { workspace: "customer data", tenant: "customer data" };

for (const route of PROJECT_RESPONSE_ROUTES) {
  const path = route.path.source.slice(1, -1).replaceAll("\\/", "/").replaceAll("[^/]+", "example");
  test(`${route.method} ${path} renders the project and organization fields for its pin`, async () => {
    for (const { from, to } of route.renames) {
      const segments = from.split(".");
      const field = segments.pop()!;
      let before: unknown = { [field]: value };
      let after: unknown = { [to]: value };
      if (path === "/v1/schedule") before = { [field]: value, project: value };
      for (let i = segments.length - 1; i >= 0; i--) {
        const segment = segments[i];
        const each = segment.endsWith("[]");
        const key = each ? segment.slice(0, -2) : segment;
        before = { [key]: each ? [before] : before };
        const parent = segments.slice(0, i + 1).join(".").replace(/\[\]$/, "");
        const publicKey = route.renames.find(({ from }) => from === parent)?.to ?? key;
        after = { [publicKey]: each ? [after] : after };
      }
      assert.deepEqual(await versionedJson(request(path, route.method, current), beforeForHandler(path, before)).json(), after, from);
      assert.deepEqual(await versionedJson(request(path, route.method, previous), beforeForHandler(path, before)).json(), before, from);
      assert.deepEqual(versionedBody(request(path, route.method, previous), after), before, "replayed or streamed current body");
    }
  });
}

function beforeForHandler(path: string, body: unknown) {
  if (path !== "/v1/schedule") return body;
  return { scheduled: [{ workspace: value }] };
}

test("new pins preserve null project scopes and downgrade nested usage without altering flow names", async () => {
  const path = "/v1/organization/usage";
  const usage = { tenant: "acme", workspaces: [{ workspace: "sales", byFlow: { workspace: { agents: 2 } } }] };
  assert.deepEqual(await versionedJson(request(path, "GET", current), usage).json(), {
    organization: "acme",
    projects: [{ project: "sales", byFlow: { workspace: { agents: 2 } } }],
  });
  assert.deepEqual(await versionedJson(request(path, "GET", previous), usage).json(), usage);
  assert.deepEqual(await versionedJson(request("/v1/me", "GET", current), { workspaces: null }).json(), { projects: null });
});

test("OpenAPI describes new response and request fields", async () => {
  const { openapiDocument } = await import("../server/openapi.ts");
  const document = openapiDocument();
  type JsonSchema = { properties: Record<string, JsonSchema>; items: JsonSchema; required?: string[] };
  type Content = { content: { "application/json": { schema: JsonSchema } } };
  const paths = document.paths as Record<string, Record<string, { responses: Record<string, Content>; requestBody: Content }>>;
  const jsonSchema = (body: Content) => body.content["application/json"].schema;
  const keys = paths["/v1/keys"];
  const listed = jsonSchema(keys.get.responses["200"]).properties.keys.items.properties;
  assert.ok(listed.projects && listed.organization && listed.a2a.properties.project);
  assert.equal(listed.workspaces, undefined);
  assert.ok(jsonSchema(keys.post.requestBody).properties.projects);
  assert.equal(jsonSchema(keys.post.requestBody).properties.workspaces, undefined);
  const signedIn = jsonSchema(paths["/v1/auth/session"].post.responses["200"]);
  assert.ok(signedIn.required?.includes("organization"));
  assert.ok(!signedIn.required?.includes("tenant"));
});
