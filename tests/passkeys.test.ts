// Passkeys (FOL-766), driven through the real routes with a software
// authenticator (a P-256 key, real WebAuthn bytes checked by
// @simplewebauthn): register, sign in, a replayed challenge, another
// browser's challenge, a wrong relying party, a counter that went back,
// another person's user handle, removal, and the ten-minute rule.
//
//     node --import ./tests/register.mjs --test tests/passkeys.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-passkeys-"));
process.env.FOLDRUN_SECRET_KEY = "passkeys-test-key";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION ??= "container";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.test";
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.test";
process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.test";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_TRUST_PROXY;

const { NextRequest } = await import("next/server");
const users = await import("../server/users.ts");
const store = await import("@/platform/passkeys");
const signinOptions = await import("../app/v1/auth/passkeys/signin/options/route.ts");
const signinVerify = await import("../app/v1/auth/passkeys/signin/verify/route.ts");
const registerOptions = await import("../app/v1/auth/passkeys/register/options/route.ts");
const list = await import("../app/v1/auth/passkeys/route.ts");
const one = await import("../app/v1/auth/passkeys/[id]/route.ts");
const { freshEnough, FRESH_MS } = await import("../server/passkeys.ts");

// ---------- a software authenticator ----------

function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  };
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("cbor: unsupported");
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

class Authenticator {
  key = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  credId = crypto.randomBytes(16);
  counter = 0;
  userHandle = "";
  rpId: string;
  origin: string;
  constructor(rpId: string, origin: string) {
    this.rpId = rpId;
    this.origin = origin;
  }

  authData(flags: number, attested?: Buffer) {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(this.counter);
    return Buffer.concat([crypto.createHash("sha256").update(this.rpId).digest(), Buffer.from([flags]), c, ...(attested ? [attested] : [])]);
  }

  create(options: { challenge: string; user: { id: string } }) {
    this.userHandle = options.user.id;
    const jwk = this.key.publicKey.export({ format: "jwk" });
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credId.length);
    const attested = Buffer.concat([Buffer.alloc(16), len, this.credId, cose]);
    const clientData = JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: this.origin, crossOrigin: false });
    const att = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", this.authData(0x45, attested)]]));
    return { id: b64u(this.credId), rawId: b64u(this.credId), type: "public-key", response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att), transports: ["internal"] }, clientExtensionResults: {} };
  }

  get(challenge: string, opts: { counter?: number; handle?: string; origin?: string } = {}) {
    this.counter = opts.counter ?? this.counter + 1;
    const ad = this.authData(0x05);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? this.origin, crossOrigin: false }));
    const sig = crypto.sign("sha256", Buffer.concat([ad, crypto.createHash("sha256").update(clientData).digest()]), this.key.privateKey);
    return { id: b64u(this.credId), rawId: b64u(this.credId), type: "public-key", response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(ad), signature: b64u(sig), userHandle: opts.handle ?? this.userHandle }, clientExtensionResults: {} };
  }
}

// ---------- requests ----------

const HOST = "dash.foldrun.test";
function req(method: string, pathname: string, opts: { body?: unknown; cookies?: Record<string, string>; host?: string } = {}) {
  const host = opts.host ?? HOST;
  const headers: Record<string, string> = { host, origin: `https://${host}`, "content-type": "application/json", "user-agent": "test" };
  if (opts.cookies) headers.cookie = Object.entries(opts.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  return new NextRequest(`https://${host}${pathname}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}
const cookieOf = (res: Response, name: string) => {
  for (const c of res.headers.getSetCookie()) if (c.startsWith(`${name}=`)) return decodeURIComponent(c.slice(name.length + 1).split(";")[0]);
  return undefined;
};

async function person(tag: string) {
  const tenant = `pk${tag}${Date.now()}`;
  const u = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
  const s = await users.mintSession(u, "test", { method: "email-code" });
  return { user: u, session: s.value };
}

async function register(session: string, auth: Authenticator, host = HOST) {
  const o = await registerOptions.POST(req("POST", "/v1/auth/passkeys/register/options", { cookies: { foldrun_session: session }, host }));
  assert.equal(o.status, 200, await o.clone().text());
  const { challengeId, options } = await o.json();
  assert.equal(options.authenticatorSelection.residentKey, "required");
  assert.equal(options.authenticatorSelection.userVerification, "required");
  const r = await list.POST(req("POST", "/v1/auth/passkeys", { cookies: { foldrun_session: session }, body: { challengeId, credential: auth.create(options), name: "Test key" }, host }));
  return r;
}

async function signIn(auth: Authenticator, opts: { counter?: number; handle?: string; reuse?: { challengeId: string; challenge: string; cookie: string }; cookie?: string; host?: string } = {}) {
  let challengeId: string, challenge: string, cookie: string;
  if (opts.reuse) ({ challengeId, challenge, cookie } = opts.reuse);
  else {
    const o = await signinOptions.POST(req("POST", "/v1/auth/passkeys/signin/options", { host: opts.host }));
    assert.equal(o.status, 200);
    const j = await o.json();
    challengeId = j.challengeId;
    challenge = j.options.challenge;
    assert.equal(j.options.userVerification, "required");
    assert.deepEqual(j.options.allowCredentials ?? [], []);
    cookie = cookieOf(o, "foldrun_pk")!;
    assert.ok(cookie);
  }
  const res = await signinVerify.POST(req("POST", "/v1/auth/passkeys/signin/verify", { cookies: { foldrun_pk: opts.cookie ?? cookie }, body: { challengeId, credential: auth.get(challenge, opts) }, host: opts.host }));
  return { res, used: { challengeId, challenge, cookie } };
}

const SESSION = users.SESSION_COOKIE;

test("register a passkey, then sign in with it: a session with its second factor done", async () => {
  assert.equal(SESSION, "foldrun_session");
  const { user, session } = await person("a");
  const auth = new Authenticator(HOST, `https://${HOST}`);
  const r = await register(session, auth);
  assert.equal(r.status, 201, await r.clone().text());
  const listed = await (await list.GET(req("GET", "/v1/auth/passkeys", { cookies: { foldrun_session: session } }))).json();
  assert.equal(listed.passkeys.length, 1);
  assert.equal(listed.passkeys[0].here, true);
  assert.equal(listed.fresh, true);
  assert.equal(JSON.stringify(listed).includes("publicKey"), false, "the key itself is never shown");

  const { res } = await signIn(auth);
  assert.equal(res.status, 200, await res.clone().text());
  const sess = cookieOf(res, SESSION);
  assert.ok(sess, "a session cookie");
  const who = await users.verifySession(sess);
  assert.equal(who?.id, user.id);
  assert.equal(who?.session?.method ?? "passkey", "passkey");
});

test("a replayed challenge, another browser's challenge and another site's passkey are refused alike", async () => {
  const { session } = await person("b");
  const auth = new Authenticator(HOST, `https://${HOST}`);
  assert.equal((await register(session, auth)).status, 201);
  const first = await signIn(auth);
  assert.equal(first.res.status, 200);
  const again = await signIn(auth, { reuse: first.used });
  assert.equal(again.res.status, 401, "a challenge is used once");
  const other = await signIn(auth, { cookie: "someone-elses-browser-secret" });
  assert.equal(other.res.status, 401, "a challenge fetched by another browser");
  // A passkey made on foldrun's host is not answered on CloudAgent's.
  const ca = await signIn(auth, { host: "dash.cloudagent.test" });
  assert.equal(ca.res.status, 401);
  // A browser answering for another origin.
  const wrongOrigin = await signIn(auth, { origin: "https://evil.test" } as never);
  assert.equal(wrongOrigin.res.status, 401);
  // The same message whatever the reason.
  assert.deepEqual(await again.res.json(), await other.res.json());
});

test("an authenticator for another relying party is refused", async () => {
  const { session } = await person("c");
  const auth = new Authenticator("evil.test", `https://${HOST}`);
  const r = await register(session, auth);
  assert.equal(r.status, 400, "registration answered for another relying party");
});

test("a counter that goes back refuses the sign-in", async () => {
  const { session } = await person("d");
  const auth = new Authenticator(HOST, `https://${HOST}`);
  assert.equal((await register(session, auth)).status, 201);
  assert.equal((await signIn(auth, { counter: 10 })).res.status, 200);
  assert.equal((await signIn(auth, { counter: 9 })).res.status, 401, "went back");
  assert.equal((await signIn(auth, { counter: 10 })).res.status, 401, "stood still");
  assert.equal((await signIn(auth, { counter: 11 })).res.status, 200);
});

test("an answer naming another person's handle is refused", async () => {
  const { session } = await person("e");
  const auth = new Authenticator(HOST, `https://${HOST}`);
  assert.equal((await register(session, auth)).status, 201);
  assert.equal((await signIn(auth, { handle: b64u("someone-else") })).res.status, 401);
});

test("removal: only one's own, and only with a recent sign-in", async () => {
  const { user, session } = await person("f");
  const other = await person("g");
  const auth = new Authenticator(HOST, `https://${HOST}`);
  const made = (await (await register(session, auth)).json()).passkey;
  const notMine = await one.DELETE(req("DELETE", `/v1/auth/passkeys/${made.id}`, { cookies: { foldrun_session: other.session } }), { params: Promise.resolve({ id: made.id }) });
  assert.equal(notMine.status, 404);
  const gone = await one.DELETE(req("DELETE", `/v1/auth/passkeys/${made.id}`, { cookies: { foldrun_session: session } }), { params: Promise.resolve({ id: made.id }) });
  assert.equal(gone.status, 200);
  assert.deepEqual(await store.passkeysOf(user.id), []);
  assert.equal((await signIn(auth)).res.status, 401, "a removed passkey signs no one in");
});

test("adding or removing needs a sign-in in the last ten minutes", async () => {
  const { user } = await person("h");
  const now = Date.now();
  const at = (start: number, mfaAt: number | null = null) => ({ ...user, session: { kind: "v2" as const, audience: null, mfa: mfaAt !== null, expires: start + 30 * 86400_000, mfaAt: mfaAt ? new Date(mfaAt) : null } });
  assert.equal(freshEnough(at(now - 60_000), now), true);
  assert.equal(freshEnough(at(now - FRESH_MS - 1000), now), false);
  assert.equal(freshEnough(at(now - 86400_000, now - 30_000), now), true, "a second factor just done counts");
  // A stale session is refused at the door with a code the page reads.
  const stale = await users.mintSession(user, "test", { method: "email-code", continues: { expires: now + 30 * 86400_000 - FRESH_MS - 60_000 } });
  const o = await registerOptions.POST(req("POST", "/v1/auth/passkeys/register/options", { cookies: { foldrun_session: stale.value } }));
  assert.equal(o.status, 403);
  assert.match(JSON.stringify(await o.json()), /reauth_required/);
});

test("an API key never reaches the passkey routes", async () => {
  const o = await registerOptions.POST(new NextRequest(`https://${HOST}/v1/auth/passkeys/register/options`, { method: "POST", headers: { host: HOST, authorization: "Bearer frk_notasession" } }));
  assert.equal(o.status, 401);
  const l = await list.GET(new NextRequest(`https://${HOST}/v1/auth/passkeys`, { headers: { host: HOST, authorization: "Bearer frk_notasession" } }));
  assert.equal(l.status, 401);
});

test("an unconfirmed address adds no passkey where addresses must be confirmed", async () => {
  const { user, session } = await person("unconf");
  assert.ok(!user.emailVerifiedAt);
  process.env.FOLDRUN_REQUIRE_EMAIL_CONFIRMATION = "1";
  try {
    const o = await registerOptions.POST(req("POST", "/v1/auth/passkeys/register/options", { cookies: { foldrun_session: session } }));
    assert.equal(o.status, 403);
    assert.match(await o.text(), /email_unconfirmed/);
  } finally {
    delete process.env.FOLDRUN_REQUIRE_EMAIL_CONFIRMATION;
  }
});

test("a password reset removes every passkey: one added by whoever had the account signs no one in", async () => {
  const { user, session } = await person("reset");
  const auth = new Authenticator(HOST, `https://${HOST}`);
  assert.equal((await register(session, auth)).status, 201);
  const { mintToken, hashFingerprint, RESET_TTL_MS } = await import("../server/auth-tokens.ts");
  const reset = await import("../app/v1/auth/reset/route.ts");
  const fresh = (await users.findUserById(user.id))!;
  const token = mintToken("reset", { u: fresh.id, h: hashFingerprint(fresh.hash), e: fresh.email }, RESET_TTL_MS);
  const r = await reset.POST(new NextRequest(`https://${HOST}/v1/auth/reset`, { method: "POST", headers: { "content-type": "application/json", host: HOST }, body: JSON.stringify({ token, password: "an entirely new long password 2" }) }));
  assert.equal(r.status, 200, await r.clone().text());
  assert.deepEqual(await store.passkeysOf(user.id), []);
  assert.equal((await signIn(auth)).res.status, 401);
});
