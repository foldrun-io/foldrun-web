// The secret form's first type is a plain value: a person who pastes a sheet's
// link must not land in the API type, whose scripts get a curl command.
//
//   node --import ./tests/register.mjs --test tests/secret-form-text.test.ts

import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { Connections } from "../app/dashboard/settings/connections.tsx";
import { apiIsOnlyALink } from "../app/dashboard/settings/connection-submit.ts";

test("Text or link comes first and is chosen; API key keeps its own entry", () => {
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: { refresh() {} } as never },
    createElement(Connections, { tenant: "acme", workspace: "desk", secrets: [{ name: "SHEET_URL", updatedAt: "2026-12-24T00:00:00Z", scope: "workspace" }], clients: [] })));
  assert.match(html, /Text or link/);
  assert.match(html, /the link of a Google Sheet/);
  assert.doesNotMatch(html, /api\.example\.com/, "no sites field on a plain value");
});

test("an address with no usable header is offered as a link", () => {
  const base_url = "https://docs.google.com/spreadsheets/d/x";
  assert.equal(apiIsOnlyALink({ base_url }), true);
  assert.equal(apiIsOnlyALink({ base_url, headers: "Website\nWord\n" }), true, "a sheet's column names are not headers");
  assert.equal(apiIsOnlyALink({ base_url, headers: "Website:\n" }), true);
  assert.equal(apiIsOnlyALink({ base_url, headers: "Authorization: Bearer x" }), false);
  assert.equal(apiIsOnlyALink({ base_url, basic_user: "ana" }), false);
  assert.equal(apiIsOnlyALink({ headers: "" }), false, "no address: the server's own error");
});
