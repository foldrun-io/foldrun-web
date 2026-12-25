// Device-code phishing (RFC 8628 §5.4), 30 Oct 2026: someone runs `foldrun
// login`, sends a person the link, and waits for them to approve it. So
//  - the approval page is told where the request came from (the trusted
//    proxy's address, coarsely; a country behind Cloudflare) and whether
//    the browser looking is on that network;
//  - a request older than ten minutes cannot be approved (410), though it
//    can still be denied.
// The file store; the database path stores the same two columns (0031).
//
//   node --import ./tests/register.mjs --test tests/cli-login-phishing.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-cli-phish-"));
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_TRUST_PROXY;
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";

const { NextRequest } = await import("next/server");
const { beginCliLogin, decideCliLogin, describeCliLogin, requestOrigin, APPROVE_WINDOW_MS, pollCliLogin, signinRef } = await import("../server/cli-login.ts");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const loginRoute = await import("../app/v1/cli/login/route.ts");
const authorizeRoute = await import("../app/v1/cli/authorize/route.ts");

const person = { tenant: "acme", email: "owner@acme.test", role: "owner" as const, workspaces: null };
await (await import("./people-fixture.ts")).ensurePeople("acme", [{ email: "owner@acme.test" }]);
const file = () => path.join(process.env.FOLDRUN_DATA!, "cli-logins.json");
/** Make a request look `ms` old, as if it had waited that long. */
const age = (code: string, ms: number) => {
  const rows = JSON.parse(fs.readFileSync(file(), "utf8")) as { code: string; createdAt: string; expiresAt: string }[];
  // Both ends move together: a request that waited is one whose expiry came closer too (Codex).
  for (const r of rows)
    if (r.code === code) {
      r.createdAt = new Date(Date.parse(r.createdAt) - ms).toISOString();
      r.expiresAt = new Date(Date.parse(r.expiresAt) - ms).toISOString();
    }
  fs.writeFileSync(file(), JSON.stringify(rows));
};

test("where a request came from is the trusted proxy's word, coarsely — never a raw header", () => {
  const h = (headers: Record<string, string>) => ({ headers: new Headers(headers) });
  assert.deepEqual(requestOrigin(h({ "x-forwarded-for": "203.0.113.9" })), { network: null, country: null }, "no trusted proxy: not known");
  process.env.FOLDRUN_TRUST_PROXY = "1";
  try {
    assert.deepEqual(requestOrigin(h({ "x-forwarded-for": "203.0.113.9", "cf-ipcountry": "AU" })), { network: "203.0.113.0/24", country: null }, "a country only from Cloudflare");
  } finally {
    delete process.env.FOLDRUN_TRUST_PROXY;
  }
});

test("the approval page is told when and from where the terminal asked, and whether it is this browser's network", async () => {
  process.env.FOLDRUN_TRUST_PROXY = "1";
  try {
    const started = await loginRoute.POST(new NextRequest("http://x/v1/cli/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({ hostname: "laptop" }),
    }));
    const { code } = (await started.json()) as { code: string };
    const look = (ip: string) => authorizeRoute.GET(new NextRequest(`http://x/v1/cli/authorize?code=${code}`, { headers: { "x-forwarded-for": ip } }));
    const same = (await (await look("203.0.113.200")).json()) as { requestedFrom: string; createdAt: string; approveBy: string; sameNetwork: boolean };
    assert.equal(same.requestedFrom, "203.0.113.0/24");
    assert.equal(same.sameNetwork, true);
    assert.equal(Date.parse(same.approveBy) - Date.parse(same.createdAt), APPROVE_WINDOW_MS);
    const other = (await (await look("198.51.100.7")).json()) as { sameNetwork: boolean };
    assert.equal(other.sameNetwork, false, "a different network is said, so the page can warn");
  } finally {
    delete process.env.FOLDRUN_TRUST_PROXY;
  }
  const unknown = await beginCliLogin("box");
  const d = await describeCliLogin(unknown.code);
  assert.equal(d?.requestedFrom, null, "not known without a trusted proxy");
});

test("a request older than the approval window is refused approval, and can still be denied", async () => {
  const fresh = await beginCliLogin("fresh");
  assert.equal(await decideCliLogin(fresh.code, "approve", person), "approved");

  const stale = await beginCliLogin("stale");
  age(stale.code, APPROVE_WINDOW_MS + 1000);
  assert.equal(await decideCliLogin(stale.code, "approve", person), "too-old");
  assert.equal(await decideCliLogin(stale.code, "deny", person), "denied");
});

test("the route answers 410 for a stale approval, with what to do", async () => {
  const user = await createUser("phish@acme-phish.test", "a long enough password 1", "acme-phish", { request: "free" });
  const cookie = `${SESSION_COOKIE}=${(await mintSession(user)).value}`;
  const stale = await beginCliLogin("carried");
  age(stale.code, APPROVE_WINDOW_MS + 1000);
  const res = await authorizeRoute.POST(new NextRequest("http://x/v1/cli/authorize", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ code: stale.code, decision: "approve" }),
  }));
  assert.equal(res.status, 410);
  const body = (await res.json()) as { error: string; code?: string };
  assert.match(body.error, /ten minutes/);
  // The page says it in its own language from this code (FOL-777: English on the Persian page).
  assert.equal(body.code, "too_old");
});

test("FOL-777: the approval page says a stale request in the page's language, and fills a link's code in only for Claude Desktop (owner, 16 Dec 2026)", () => {
  for (const lang of ["en", "fa"]) {
    const words = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, `../messages/${lang}/auth.json`), "utf8"))["cli-authorize-authorize"];
    assert.match(words.tooOld, /<span>\{cli\} login<\/span>/, lang);
    assert.doesNotMatch(words.tooOld, /foldrun/i, lang);
  }
  assert.match(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../messages/fa/auth.json"), "utf8"))["cli-authorize-authorize"].tooOld, /[\u0600-\u06FF]/);
  const page = fs.readFileSync(path.join(import.meta.dirname, "../app/(auth)/cli/authorize/authorize.tsx"), "utf8");
  assert.match(page, /res\.status === 410 \|\| body\.code === "too_old"\) setTooOld\(true\)/);
  assert.match(page, /\$rich\("auth\.cli-authorize-authorize\.tooOld"/);
  // Typing the terminal's code is the proof for `foldrun login`'s code page (device-code phishing): a link's
  // code starts the field only for an app's sealed OAuth request, which types nothing; Claude Desktop's is
  // filled in once the server says the request is Desktop's (owner, 16 Dec 2026, the risk named), from the
  // server's answer, never from the link.
  assert.match(page, /const \[code, setCode\] = useState\(appRequest \? fromUrl : ""\);/);
  assert.doesNotMatch(page, /setCode\([^)]*(fromUrl|linked)/);
  assert.match(page, /if \(r\?\.hostname !== DESKTOP_HOST\) return;/);
  // Nor shown in it some other way: the field's value is the typed code alone (Codex). A render test would be
  // better; this repository has no React renderer in its tests.
  assert.match(page, /<Input\s+value=\{code\}/);
  assert.doesNotMatch(page, /value=\{[^}]*fromUrl/);
});

test("ten minutes to approve — a person who first signs in by email code is not refused at minute six — and a key approved in the last second is still collected (15 Dec 2026)", async () => {
  const r = await beginCliLogin("laptop");
  assert.equal(Date.parse(r.expiresAt) - Date.parse(r.createdAt), APPROVE_WINDOW_MS + 60_000);
  age(r.code, 7 * 60 * 1000);
  assert.equal(await decideCliLogin(r.code, "approve", person), "approved");
  const last = await beginCliLogin("laptop");
  age(last.code, APPROVE_WINDOW_MS - 1000);
  assert.equal(await decideCliLogin(last.code, "approve", person), "approved");
  age(last.code, 2000); // the CLI's next poll comes after the window has closed
  assert.equal((await pollCliLogin(last.id)).status, "approved");
});

test("a sign-in's start, link, lookup and decision are in the ops log by one keyed reference — never its code, id, machine or account (15 Dec 2026, Codex)", async () => {
  const { logCliLoginOpened } = await import("../server/cli-login.ts");
  // The page says `opened` after it is sent (after()), which needs a request scope: the logger is called
  // here as the page calls it, and the page is held to calling it that way.
  const pageSrc = fs.readFileSync(path.join(import.meta.dirname, "../app/(auth)/cli/authorize/page.tsx"), "utf8");
  assert.match(pageSrc, /after\(\(\) => logCliLoginOpened\(linked\)/);
  const user = await createUser("trace@acme-trace.test", "a long enough password 1", "acme-trace", { request: "free" });
  const cookie = `${SESSION_COOKIE}=${(await mintSession(user)).value}`;
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    const r = await beginCliLogin("nika-pc");
    const ref = signinRef(r.code);
    assert.match(ref, /^[0-9a-f]{16}$/);
    assert.equal(signinRef(r.code.replace("-", "").toLowerCase()), ref, "a code typed any way finds the same lines");
    await logCliLoginOpened(r.code);
    assert.equal((await authorizeRoute.GET(new NextRequest(`http://localhost/v1/cli/authorize?code=${r.code}`))).status, 200);
    const post = (code: string) =>
      authorizeRoute.POST(new NextRequest("http://x/v1/cli/authorize", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ code, decision: "deny" }) }));
    // Approving under a role the page did not show is refused and traced (Codex).
    const moved = await authorizeRoute.POST(new NextRequest("http://x/v1/cli/authorize", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ code: r.code, decision: "approve", shown: { role: "viewer" } }) }));
    assert.equal(moved.status, 412);
    await post(r.code);
    await post("ZZZZ-9999");
    // A refusal before any lookup, for a code that names nothing: its outcome alone (Codex).
    await authorizeRoute.POST(new NextRequest("http://x/v1/cli/authorize", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ code: "YYYY-8888", decision: "approve", shown: { role: "viewer" } }) }));
    const ev = (name: string) => lines.filter((l) => l.includes(`cli.login.${name}`));
    for (const name of ["start", "opened", "looked_up"]) {
      assert.equal(ev(name).length, 1, name);
      assert.match(ev(name)[0], new RegExp(ref), name);
    }
    const decided = ev("decided");
    assert.equal(decided.length, 4);
    assert.match(decided[3], /account-moved/);
    assert.doesNotMatch(decided[3], /signin|YYYY/);
    assert.match(decided[0], new RegExp(ref));
    assert.match(decided[0], /account-moved/);
    assert.match(decided[1], new RegExp(ref));
    assert.match(decided[1], /denied/);
    assert.match(decided[2], /not-found/);
    assert.doesNotMatch(decided[2], /signin|ZZZZ/, "a code that matched nothing is said by its outcome alone");
    const all = lines.join("\n");
    for (const secret of [r.code, r.code.replace("-", ""), r.id, "nika-pc", "acme-trace", "trace@"]) assert.ok(!all.includes(secret), secret);
  } finally {
    console.log = log;
  }
});

test("Claude Desktop's sign-in page is never called the CLI's: tab, heading, refusal and an unknown code (25 Dec 2026)", () => {
  const dir = path.join(import.meta.dirname, "..");
  const page = fs.readFileSync(path.join(dir, "app/(auth)/cli/authorize/authorize.tsx"), "utf8");
  const head = fs.readFileSync(path.join(dir, "app/(auth)/cli/authorize/page.tsx"), "utf8");
  assert.match(page, /<h1[^>]*>\{desktop && !appRequest \? \$t\("auth\.cli-authorize-authorize\.desktopSignIn"\)/);
  assert.match(page, /doneDesktop \? \$t\("auth\.cli-authorize-authorize\.desktopDenied"\)/);
  assert.match(page, /desktop \? \$t\("auth\.cli-authorize-authorize\.desktopNoRequest"\)/);
  assert.match(head, /from === "desktop" && !request \? \$t\("auth\.cli-authorize-page\.desktopSignIn"\)/);
  for (const lang of ["en", "fa"]) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, `messages/${lang}/auth.json`), "utf8"));
    for (const s of [m["cli-authorize-page"].desktopSignIn, ...["desktopSignIn", "desktopDenied", "desktopNoRequest"].map((k) => m["cli-authorize-authorize"][k])]) {
      assert.match(s, /Claude Desktop/);
      assert.doesNotMatch(s, /CLI|terminal|ترمینال|\{cli\}/, `${lang}: ${s}`);
    }
  }
});
