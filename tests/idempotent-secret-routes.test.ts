// The invite and share routes answer with a live secret (the join token in
// `path`; the share token and the url that holds it). The idempotency replay
// keeps an answer for 24 hours unless the route names those fields
// (FOL-237): the mechanism is tested in idempotency-scope.test.ts, this holds
// the two routes to it.
//
//   node --import ./tests/register.mjs --test tests/idempotent-secret-routes.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const named = (file: string, fields: string[]) => {
  const src = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  assert.ok(src.includes(`secretFields: [${fields.map((f) => `"${f}"`).join(", ")}]`), `${file} names ${fields.join(", ")} as secret`);
};

test("the invite route does not keep the join path", () => named("../app/v1/organization/route.ts", ["path"]));
test("the share route does not keep the token or url", () => named("../app/v1/projects/[workspace]/shares/route.ts", ["token", "url"]));

test("the hook test route does not keep the event the tester typed secrets into", () => named("../app/v1/projects/[workspace]/hooks/[flow]/test/route.ts", ["event"]));
test("the upload-url route does not keep a presigned URL", () => {
  const src = fs.readFileSync(new URL("../app/v1/projects/[workspace]/storage/upload-url/route.ts", import.meta.url), "utf8");
  assert.ok(src.includes("NO_REPLAY_HEADER"), "marked not to be replayed");
});
