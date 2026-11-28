// A start's request id (FOL-482), on files: a client makes an id before it
// sends a cloud turn or job, so an answer lost on the way back never costs a
// second run. The scenarios are shared with run-request-db.test.ts.
//
//   node --import ./tests/register.mjs --test tests/run-request-route.test.ts

import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-request-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
await (await import("./people-fixture.ts")).ensurePeople("acme", [{ email: "ana@acme.test" }]);

const { runRequestScenarios } = await import("./run-request-scenarios.ts");
await runRequestScenarios((name, fn) => test(name, fn), "acme");
