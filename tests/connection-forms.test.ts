import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { secretsUsedByApi } from "@/lib/api-tools";
import { configMatter } from "@/lib/matter";
import { parseToolDef } from "@/lib/store";
import { isNewToolName } from "@/lib/tool-names";
import { isWebhookEventFilter, WEBHOOK_EVENTS } from "@/lib/webhook-events";
import { AddConnectionTool } from "../components/add-connection-tool.tsx";
import { connectionToolFiles, draftSecretExists, toolAddressValid, toolSignInChoices, unpinnedConnectionProgram } from "../components/connection-tool-model.ts";
import { subscriptionEventGroups, webhookReceiverUrlValid, WebhookSubscriptionsCard } from "../app/dashboard/settings/webhook-subscriptions.tsx";
import { webhookEventDescriptions } from "../components/value-labels.ts";

test("connection dialogs validate tool names, transports and pinned sandbox programs", () => {
  for (const name of ["crm", "crm-2", "true"]) assert.equal(isNewToolName(name), true);
  for (const name of ["12123", "2crm", "-crm", "crm--tools", "Crm", "crm_tools"]) assert.equal(isNewToolName(name), false);
  assert.equal(unpinnedConnectionProgram("/usr/bin/npx", "-y\n@scope/package"), "@scope/package");
  assert.equal(unpinnedConnectionProgram("npx", "-y\n@scope/package@1.2.3"), null);
  assert.equal(toolAddressValid("websocket", "https://socket.test", false), false);
  assert.equal(toolAddressValid("sse", "http://mcp.test/sse", true), false);
  assert.equal(toolAddressValid("grpc", "rpc.test:0", false), false);
  assert.equal(toolAddressValid("grpc", "[::1]:443", true), true);
});

test("generated definitions read as the specified protocol and keep only a vault reference", () => {
  const base = { name: "true", args: "-y\n@scope/package@1.2.3", methods: ["GET", "POST"], header: "Authorization", secret: "VAULT_TOKEN", bearer: true, proto: 'syntax = "proto3";' };
  const cases = [
    ["stdio", "npx", "mcp"], ["http", "https://mcp.test/mcp", "mcp"], ["sse", "https://mcp.test/sse", "mcp"],
    ["rest", "https://api.test/v1", "http"], ["graphql", "https://api.test/graphql", "graphql"],
    ["websocket", "wss://api.test/socket", "websocket"], ["grpc", "rpc.test:443", "grpc"],
  ] as const;
  for (const [kind, address, expected] of cases) {
    const files = connectionToolFiles({ ...base, kind, address });
    const raw = files.at(-1)!.content;
    const { data } = configMatter(raw);
    assert.equal(data.name, "true");
    const parsed = parseToolDef(data, "fallback", raw, (rel) => ({ text: files.find((file) => file.path.endsWith(rel))!.content }));
    assert.equal(parsed?.name, "true");
    assert.equal(parsed?.kind === "http" ?
      (parsed.spec.grpc ? "grpc" : parsed.spec.websocket ? "websocket" : parsed.spec.graphql ? "graphql" : "http") : parsed?.kind, expected);
    if (kind === "stdio") assert.equal(data.headers, undefined);
    else assert.equal(data.headers.Authorization, "Bearer ${VAULT_TOKEN}");
    if (parsed?.kind === "http") assert.ok(secretsUsedByApi(parsed.spec).includes("VAULT_TOKEN"));
    if (parsed?.kind === "mcp" && kind !== "stdio") assert.equal(parsed.spec.headers.Authorization, "Bearer ${VAULT_TOKEN}");
    if (kind === "sse") assert.equal(parsed?.kind === "mcp" && parsed.spec.type, "sse");
    if (kind === "grpc") assert.equal(files[0].path, "true/service.proto");
  }
});

test("connection pages offer their own dialog labels", () => {
  const render = (mcp: boolean) => renderToStaticMarkup(createElement(AddConnectionTool, {
    mcp, tenant: "acme", project: null, projects: ["desk", "ops"], organization: true, canConnectOAuth: true,
  }));
  assert.match(render(true), /aria-haspopup="dialog"[^>]*>.*Add MCP server/);
  assert.match(render(false), /aria-haspopup="dialog"[^>]*>.*Add API/);
});

test("event subscriptions cover every filter once and visibly start with all Projects", () => {
  const names = subscriptionEventGroups().flatMap((group) => group.events);
  assert.ok(names.every(isWebhookEventFilter));
  assert.deepEqual([...names].sort(), [...WEBHOOK_EVENTS.map((event) => event.name).filter((name) => name !== "test"), "*", "asking"].sort());
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: Object.create(null),
    children: createElement(WebhookSubscriptionsCard, {
      tenant: "acme", subscriptions: [], events: webhookEventDescriptions(), availableProjects: ["desk", "ops"], max: 10,
    }),
  }));
  assert.match(html, /placeholder="All Projects"/);
  assert.match(html, /aria-label="Remove Failed"/);
  assert.match(html, /aria-label="Remove Awaiting approval"/);
  assert.doesNotMatch(html, /aria-label="Remove Questions"/);
  assert.doesNotMatch(html, /\stitle=/);
  for (const url of ["", "https://", "ftp://example.test", "https:///example.test", "https://bad host.test", "https://name:pass@example.test"]) {
    assert.equal(webhookReceiverUrlValid(url), false, url);
  }
  assert.equal(webhookReceiverUrlValid("https://example.test/events?topic=run"), true);
  assert.equal(webhookReceiverUrlValid("http://localhost:8181/events"), true);
});

test("the OAuth picker shows OAuth recipes, client credentials, service accounts and static OAuth grants by name", () => {
  const entries: Parameters<typeof toolSignInChoices>[0] = [
    { name: "BROWSER", scope: "account", kind: "oauth2" },
    { name: "M2M", scope: "workspace", kind: "oauth2" },
    { name: "SERVICE", scope: "workspace", kind: "service-account" },
    { name: "PLAIN", scope: "workspace" },
    { name: "GITHUB", scope: "account" },
    { name: "SCOPED", scope: "account", kind: "oauth2", workspaces: ["desk"] },
  ];
  const grants = [{ name: "GITHUB" }, { name: "PLAIN" }];
  assert.deepEqual(toolSignInChoices(entries, grants, "desk", true).map((s) => s.name), ["BROWSER", "M2M", "SERVICE", "GITHUB", "SCOPED"]);
  const account = entries.filter((s) => s.scope === "account");
  assert.deepEqual(toolSignInChoices(account, grants, "", true).map((s) => s.name), ["BROWSER", "GITHUB"]);
  assert.deepEqual(toolSignInChoices(entries, grants, "desk", false).map((s) => s.name), ["BROWSER", "M2M", "SERVICE", "PLAIN", "GITHUB", "SCOPED"]);
  assert.deepEqual(toolSignInChoices(entries, grants, "ops", true).map((s) => s.name), ["BROWSER", "M2M", "SERVICE", "GITHUB"]);
});

test("tool drafts reserve secret names in the selected scope for browser and device sign-in", () => {
  const draft = "44fd3a9b-b061-4722-a312-6bd09f295e2d";
  const secrets = [{ name: "ORG_TOKEN", scope: "account" }, { name: "PROJECT_TOKEN", scope: "workspace" }];
  assert.equal(draftSecretExists(secrets, "PROJECT_TOKEN", "desk", draft), true);
  assert.equal(draftSecretExists(secrets, "ORG_TOKEN", undefined, draft), true);
  assert.equal(draftSecretExists(secrets, "ORG_TOKEN", "desk", draft), false);
  assert.equal(draftSecretExists(secrets, "PROJECT_TOKEN", undefined, draft), false);
  assert.equal(draftSecretExists(secrets, "PROJECT_TOKEN", "desk", "dashboard"), false);
});

test("an OAuth app is selected before consent starts so a failed start can be retried", async () => {
  const { finishOAuthAppRegistration, connectionSubmitBlocked } = await import("../app/dashboard/settings/connection-submit.ts");
  let selected: string | undefined;
  await assert.rejects(finishOAuthAppRegistration(Response.json({ name: "saved-app" }), (name) => {
    selected = name;
  }, async (app) => {
    assert.equal(selected, app.name);
    throw new Error("provider PAR failed");
  }, () => "registration failed"), /provider PAR failed/);
  assert.equal(selected, "saved-app");
  assert.equal(connectionSubmitBlocked({ kind: "oauth", name: "TOKEN", savedApp: !!selected, newApp: false, busy: false }), false);
});

test("organization drafts can create credentials eligible for the organization tool picker", async () => {
  const { newConnectionProjectChoices } = await import("../app/dashboard/settings/connection-submit.ts");
  const projects = ["desk", "ops"];
  assert.equal(newConnectionProjectChoices(projects, "b73982f3-9b36-45f7-8db3-f4be21bf5468"), undefined);
  assert.deepEqual(newConnectionProjectChoices(projects, "dashboard"), projects);
});
