// The Connections form's submit rule (FOL-677): an MCP server is sent with a
// name and its URL; an OAuth app needs a saved or a new app; busy never.
//
//   node --import ./tests/register.mjs --test tests/connection-submit.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { connectionSubmitBlocked } from "../app/dashboard/settings/connection-submit.ts";

const base = { busy: false, name: "TRACKER", savedApp: false, newApp: false };

test("an MCP server: sendable with a name and a URL, without any saved app", () => {
  assert.equal(connectionSubmitBlocked({ ...base, kind: "mcp", mcpUrl: "https://mcp.example.com/mcp" }), false);
  assert.equal(connectionSubmitBlocked({ ...base, kind: "mcp", mcpUrl: "  " }), true);
  assert.equal(connectionSubmitBlocked({ ...base, kind: "mcp", name: "", mcpUrl: "https://mcp.example.com/mcp" }), true);
});

test("an OAuth app needs a saved or a new app; busy blocks everything", () => {
  assert.equal(connectionSubmitBlocked({ ...base, kind: "oauth" }), true);
  assert.equal(connectionSubmitBlocked({ ...base, kind: "oauth", savedApp: true }), false);
  assert.equal(connectionSubmitBlocked({ ...base, kind: "oauth", newApp: true }), false);
  assert.equal(connectionSubmitBlocked({ ...base, kind: "token", busy: true }), true);
  assert.equal(connectionSubmitBlocked({ ...base, kind: "token" }), false);
});
