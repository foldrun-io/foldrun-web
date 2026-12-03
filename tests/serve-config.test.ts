// serve.mts (FOL-687): the timeouts it runs with are the ones `next start`
// ran with (Node's own), and its SIGTERM drain never outlasts the pod's grace.
//
//   node --import ./tests/register.mjs --test tests/serve-config.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { SERVER_TIMEOUTS, MAX_DRAIN_MS, drainMs } from "../server/serve-config.ts";

test("the timeouts are a plain Node server's, as `next start` without --keepAliveTimeout leaves them", () => {
  const plain = http.createServer();
  assert.deepEqual(SERVER_TIMEOUTS, { keepAliveTimeout: plain.keepAliveTimeout, headersTimeout: plain.headersTimeout, requestTimeout: plain.requestTimeout });
});

test("the drain window: 25 s by default, shortened by FOLDRUN_DRAIN_MS, never past the pod's grace", () => {
  assert.equal(MAX_DRAIN_MS, 25_000);
  assert.ok(MAX_DRAIN_MS < 30_000, "inside Kubernetes' default 30 s grace");
  assert.equal(drainMs(undefined), MAX_DRAIN_MS);
  assert.equal(drainMs("3000"), 3000);
  assert.equal(drainMs("25000"), 25_000);
  for (const bad of ["60000", "25001", "0", "-5", "1.5", "abc", "", "Infinity"]) assert.equal(drainMs(bad), MAX_DRAIN_MS, bad);
});
