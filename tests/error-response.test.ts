// What a thrown thing becomes on the wire: a refusal keeps its sentence, a
// bug becomes a 500 with nothing in it, a missing file is a 404 without
// the path.
//
//   node --import ./tests/register.mjs --test tests/error-response.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, errorStatus, errorResponse, busyDelivery } from "../server/api.ts";

test("an ApiError and a core error with a status keep both", () => {
  assert.deepEqual(errorStatus(new ApiError("sign in first", 401)), { status: 401, message: "sign in first", internal: false });
  const broke = Object.assign(new Error("out of credits"), { status: 402 });
  assert.deepEqual(errorStatus(broke), { status: 402, message: "out of credits", internal: false });
});

test("a plain Error is a refusal written for the caller: 400, verbatim", () => {
  assert.deepEqual(errorStatus(new Error("expected { id }")), { status: 400, message: "expected { id }", internal: false });
  assert.equal(errorStatus("a string").status, 400);
});

test("a Node system error never carries its path out; ENOENT is a 404", () => {
  const enoent = Object.assign(new Error("ENOENT: no such file or directory, open '/data/acme/secrets.json'"), { code: "ENOENT", syscall: "open", path: "/data/acme/secrets.json" });
  assert.deepEqual(errorStatus(enoent), { status: 404, message: "not found", internal: true });
  const eacces = Object.assign(new Error("EACCES: permission denied, open '/data/acme/keys.json'"), { code: "EACCES", syscall: "open" });
  const out = errorStatus(eacces);
  assert.equal(out.status, 500);
  assert.ok(!out.message.includes("/data"), "the path stays on the server");
});

test("a TypeError is a bug: 500 with a generic sentence", () => {
  const out = errorStatus(new TypeError("Cannot read properties of undefined (reading 'steps')"));
  assert.equal(out.status, 500);
  assert.ok(!out.message.includes("undefined"));
  assert.equal(errorStatus(new SyntaxError("Unexpected token } in JSON")).status, 400);
});

test("errorResponse sends the status and only the safe message, and logs the rest", async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => void logged.push(String(line));
  try {
    const res = errorResponse(new TypeError("x is not a function"));
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "something went wrong on our side" });
    assert.ok(logged.some((l) => l.includes("x is not a function")), "the detail reached the log");
    logged.length = 0;
    const refusal = errorResponse(new Error("no such workspace"));
    assert.equal(refusal.status, 400);
    assert.deepEqual(await refusal.json(), { error: "no such workspace" });
    assert.equal(logged.length, 0, "a refusal is not an incident");
  } finally {
    console.error = original;
  }
});

test("a refusal's own code and figures ride beside its sentence; a delivery at the waiting cap is a 503 to retry (FOL-100)", async () => {
  const cap = Object.assign(new Error("this account already has 50 runs waiting for their turn"), { status: 409, code: "waiting_cap", limit: 50, waiting: 50 });
  const res = errorResponse(cap);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "this account already has 50 runs waiting for their turn", code: "waiting_cap", limit: 50, waiting: 50 });
  // No status of its own, or an errno: no code on the wire.
  assert.deepEqual(await errorResponse(Object.assign(new Error("x"), { code: "waiting_cap" })).json(), { error: "x" });
  const enoent = Object.assign(new Error("ENOENT: /data/x"), { code: "ENOENT", syscall: "open", status: 404 });
  assert.equal("code" in (await errorResponse(enoent).json()), false);
  const busy = busyDelivery(cap)!;
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "60");
  assert.equal((await busy.json()).code, "waiting_cap");
  assert.equal(busyDelivery(new Error("out of credit")), null);
});

// 9 Dec 2026, cloudhost's burst: the pool's connect timeout reached the
// caller as a 400 "timeout exceeded when trying to connect" (a plain Error),
// and, wrapped by drizzle, as a 500 — both a busy database, told wrong.
test("a busy database is a 503 with Retry-After, whether the pool's timeout comes bare or wrapped", async () => {
  const bare = new Error("timeout exceeded when trying to connect");
  const wrapped = Object.assign(new Error('Failed query: select "state" from "operator_accounts"\nparams: acme'), { query: 'select "state" from "operator_accounts"', params: ["acme"], cause: bare });
  const full = Object.assign(new Error("sorry, too many clients already"), { code: "53300", severity: "FATAL" });
  const records = Object.assign(new Error("the records database did not answer within 3000 ms"), { code: "RECORDS_TIMEOUT", ms: 3000, outcome: "unknown" });
  for (const err of [bare, wrapped, full, records]) {
    const out = errorStatus(err);
    assert.equal(out.status, 503, err.message);
    assert.ok(!out.message.includes("operator_accounts") && !out.message.includes("acme") && !out.message.includes("timeout exceeded"), "nothing of the query or the driver");
    const original = console.log;
    console.log = () => {};
    try {
      const res = errorResponse(err);
      assert.equal(res.status, 503);
      // A change whose fate is unknown is kept for its key (Codex r14): read it back, no Retry-After.
      assert.equal(res.headers.get("retry-after"), err === records ? null : "3");
      assert.equal(res.headers.get("x-foldrun-keep-replay"), err === records ? "1" : null);
    } finally {
      console.log = original;
    }
  }
  assert.match(errorStatus(records).message, /may or may not have been saved/, "a commit given up on says so");
  // Only these: a plain refusal is still the caller's 400, and other database faults a 500.
  assert.equal(errorStatus(new Error("expected { id }")).status, 400);
  assert.equal(errorStatus(Object.assign(new Error("duplicate key"), { code: "23505", severity: "ERROR" })).status, 500);
});

test("only the database layer's own faults are busy; a refusal with its own status keeps it (Codex r1)", () => {
  const original = console.log;
  console.log = () => {};
  try {
    assert.equal(errorStatus(Object.assign(new Error("expected { host }"), { status: 400, code: "08001" })).status, 400, "a written refusal, whatever its code");
    // The records bridge marks the server's refusal with database: true and no severity.
    assert.equal(errorStatus(Object.assign(new Error("sorry, too many clients already"), { code: "53300", database: true })).status, 503);
    // The commit's fate unknown (r3 #6): a 503 that says to read it back.
    const unresolved = errorStatus(Object.assign(new Error("transaction resolution unknown"), { code: "08007", severity: "FATAL" }));
    assert.equal(unresolved.status, 503);
    assert.match(unresolved.message, /may or may not have been saved/);
    // The pooler's wait for a server connection timed out (Codex r10): busy, nothing ran;
    // any other protocol error is not.
    const pooler = errorStatus(Object.assign(new Error("query_wait_timeout"), { code: "08P01", severity: "FATAL" }));
    assert.equal(pooler.status, 503);
    assert.doesNotMatch(pooler.message, /may or may not/);
    assert.notEqual(errorStatus(Object.assign(new Error("invalid frontend message"), { code: "08P01", severity: "FATAL" })).status, 503);
    // The server shutting down under a statement (Codex r8): busy, its fate unknown.
    for (const code of ["57P01", "57P02"]) {
      const shut = errorStatus(Object.assign(new Error("terminating connection due to administrator command"), { code, severity: "FATAL" }));
      assert.equal(shut.status, 503, code);
      assert.match(shut.message, /may or may not have been saved/, code);
    }
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read", errno: -54 });
    assert.equal(errorStatus(Object.assign(new Error("Failed query: select 1\nparams: "), { query: "select 1", params: [], cause: reset })).status, 503, "a connection lost under a query");
    assert.equal(errorStatus(reset).status, 500, "a bare socket error is not the database's");
    // billing_unreadable thrown on its own (the plan-limit check's): Retry-After all the same.
    const res = errorResponse(Object.assign(new Error("the account's plan could not be read just now — try again in a few seconds"), { status: 503, code: "billing_unreadable" }));
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "3");
  } finally {
    console.log = original;
  }
});

test("the pooler's refusals while the database restarts are a 503 with Retry-After, not a 500 (11 Dec 2026)", () => {
  const original = console.log;
  console.log = () => {};
  try {
    const pooler = (message: string) => Object.assign(new Error(message), { code: "08P01", severity: "ERROR" });
    const wrap = (cause: Error) => Object.assign(new Error('Failed query: select "id" from "runs"\nparams: '), { query: 'select "id" from "runs"', params: [], cause });
    for (const m of [
      "server login has been failing, cached error: connect failed (server_login_retry)",
      "pooler error: server login has been failing, cached error: the database system is shutting down (server_login_retry)",
      "no more connections allowed (max_client_conn)",
      "pgbouncer cannot connect to server",
    ]) {
      for (const err of [pooler(m), wrap(pooler(m))]) {
        const out = errorStatus(err);
        assert.equal(out.status, 503, m);
        assert.doesNotMatch(out.message, /may or may not/, `refused before anything ran: ${m}`);
        assert.doesNotMatch(out.message, /server login|max_client_conn|pgbouncer|runs/, "nothing of the pooler or the query");
        const res = errorResponse(err);
        assert.equal(res.status, 503);
        assert.equal(res.headers.get("retry-after"), "3", m);
      }
    }
    // Its server connection dying under a query: busy, and the change may have landed.
    const crashed = errorStatus(wrap(pooler("server conn crashed?")));
    assert.equal(crashed.status, 503);
    assert.match(crashed.message, /may or may not have been saved/);
    // A connection reset under a query, as the pooler's socket closes.
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" });
    assert.equal(errorResponse(wrap(reset)).status, 503);
    // Still not busy: another protocol error, the pooler's words quoted inside one (Codex r1),
    // and the same words from a refusal someone wrote.
    assert.equal(errorStatus(pooler("invalid frontend message")).status, 500);
    assert.equal(errorStatus(pooler('bind message supplies 0 parameters, but prepared statement "server conn crashed" requires 1')).status, 500);
    assert.equal(errorStatus(pooler('bind message supplies 0 parameters, but prepared statement "no more connections allowed" requires 1')).status, 500);
    assert.equal(errorStatus(Object.assign(new Error("no more connections allowed"), { status: 429 })).status, 429);
  } finally {
    console.log = original;
  }
});

test("a connection lost under a query may have saved the change: the 503 says read it back (Codex r2)", () => {
  const original = console.log;
  console.log = () => {};
  try {
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" });
    const wrapped = Object.assign(new Error("Failed query: insert …\nparams: "), { query: "insert …", params: [], cause: reset });
    assert.match(errorStatus(wrapped).message, /may or may not have been saved/);
    assert.doesNotMatch(errorStatus(new Error("timeout exceeded when trying to connect")).message, /may or may not/, "the pool's timeout sent nothing");
  } finally {
    console.log = original;
  }
});
