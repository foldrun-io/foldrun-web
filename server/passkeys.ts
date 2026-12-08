// Passkeys on the dashboard (FOL-766; foldrun-infra docs/sign-in-and-git-plan.md
// §3), as cloudhost's (api/src/passkeys.ts):
//
// - discoverable credentials (resident keys): signing in asks for no address;
// - user verification required at registration and at every use, so a
//   passkey is the device plus its PIN or biometric, two factors in one. A
//   passkey sign-in is therefore not asked for the authenticator app after
//   it, and its session starts with its second factor done (cloudhost: "a
//   passkey sign-in starts stepped up");
// - adding or removing one needs a sign-in (or second factor) in the last
//   ten minutes: a stolen session must not add its own way in. foldrun has
//   no step-up dialog; "sign in again" is how a person refreshes it;
// - the relying party is the dashboard's own host for the request's brand
//   (publicOrigin: the configured address, never a header a caller writes),
//   so dash.foldrun.io, dash.foldrun.dev and CloudAgent's hosts each have
//   their own passkeys; a passkey made on one is refused on another;
// - challenges are used once, live five minutes, and are bound to the
//   session (registration) or to an HttpOnly cookie of the browser that
//   asked (sign-in): a challenge fetched elsewhere cannot be answered here;
// - the signature counter only moves forward; a step back (a cloned
//   authenticator, a replay) refuses the sign-in.
//
// Browser only: an API key is refused (session routes), and the CLI has no
// passkey verb (tests/surface-coverage NOT_IN_CLI says why).

import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { publicOrigin } from "@/server/auth-flows";
import {
  addPasskey,
  findPasskeyByCredential,
  issuePasskeyChallenge,
  takePasskeyChallenge,
  usePasskey as recordPasskeyUse,
  type Passkey,
} from "@/platform/passkeys";
import { brandForHost } from "@/server/locale-host";
import { SESSION_DAYS } from "@/server/sessions";
import type { UserRecord } from "@/server/users";

export const PASSKEY_COOKIE = "foldrun_pk";
export const PASSKEY_COOKIE_PATH = "/v1/auth/passkeys/signin";
/** How recent a sign-in (or second factor) must be to add or remove a passkey. */
export const FRESH_MS = 10 * 60 * 1000;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 5 * 60 * 1000;

export const REAUTH = "sign in again to change your passkeys: it has been more than ten minutes";

/** A passkey as its person sees it; `here`: made for this site. */
export function passkeyView(p: Passkey, rpId: string) {
  return { id: p.id, name: p.name, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt, here: p.rpId === rpId };
}

/** One refusal for every failed passkey sign-in, whatever went wrong. */
export const PASSKEY_FAILED = "that passkey could not sign you in";

export class PasskeyRefused extends Error {
  reason: string;
  constructor(reason: string) {
    super(PASSKEY_FAILED);
    this.reason = reason;
  }
}

/** The relying party for this request: the dashboard's own origin and host. */
export function relyingParty(req: NextRequest): { origin: string; rpId: string } {
  const origin = publicOrigin(req);
  return { origin, rpId: new URL(origin).hostname };
}

export const bindingOf = (v: string) => crypto.createHash("sha256").update(`foldrun-passkey:${v}`).digest("base64url");

/** When this session last proved who it is: its second factor, else its start. */
export function provedAt(me: UserRecord): number | null {
  const s = me.session;
  if (!s) return null;
  const mfa = s.mfaAt ? new Date(s.mfaAt).getTime() : 0;
  // A session lives SESSION_DAYS from its start, so its start is its end less
  // that; a session that continued another is older still (conservative).
  const started = typeof s.expires === "number" ? s.expires - SESSION_MS : 0;
  const at = Math.max(mfa, started);
  return at > 0 ? at : null;
}

export function freshEnough(me: UserRecord, now = Date.now()): boolean {
  const at = provedAt(me);
  return at !== null && now - at <= FRESH_MS;
}

const userHandle = (userId: string) => new TextEncoder().encode(userId);

// ---------- registration ----------

export async function registrationOptions(req: NextRequest, me: UserRecord, sessionToken: string, have: Passkey[]) {
  const { rpId } = relyingParty(req);
  const options = await generateRegistrationOptions({
    rpName: brandForHost(req.headers.get("host")) === "cloudagent" ? "CloudAgent" : "foldrun",
    rpID: rpId,
    userID: userHandle(me.id),
    userName: me.email,
    userDisplayName: me.email,
    timeout: TIMEOUT_MS,
    attestationType: "none",
    excludeCredentials: have.filter((p) => p.rpId === rpId).map((p) => ({ id: p.credentialId, transports: p.transports as AuthenticatorTransport[] })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
  });
  const c = await issuePasskeyChallenge({ challenge: options.challenge, purpose: "register", userId: me.id, binding: bindingOf(`session:${sessionToken}`), rpId });
  return { challengeId: c.id, options };
}

export async function finishRegistration(req: NextRequest, me: UserRecord, sessionToken: string, body: { challengeId?: unknown; credential?: unknown; name?: unknown }): Promise<Passkey> {
  const { origin, rpId } = relyingParty(req);
  const c = await takePasskeyChallenge(body.challengeId, "register");
  if (!c || !sessionToken || c.userId !== me.id || c.binding !== bindingOf(`session:${sessionToken}`) || c.rpId !== rpId) throw new PasskeyRefused("challenge");
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response: body.credential as RegistrationResponseJSON,
      expectedChallenge: c.challenge,
      expectedOrigin: origin,
      expectedRPID: rpId,
      requireUserVerification: true,
    });
  } catch {
    throw new PasskeyRefused("registration");
  }
  if (!verified.verified || !verified.registrationInfo) throw new PasskeyRefused("registration");
  const { credential } = verified.registrationInfo;
  return addPasskey({
    userId: me.id,
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString("base64url"),
    counter: credential.counter,
    transports: credential.transports ?? [],
    rpId,
    name: typeof body.name === "string" && body.name.trim() ? body.name : "Passkey",
  });
}

// ---------- sign-in ----------

/** Options for a passkey sign-in, and the browser secret its answer must come with. */
export async function signInOptions(req: NextRequest) {
  const { rpId } = relyingParty(req);
  const options = await generateAuthenticationOptions({ rpID: rpId, userVerification: "required", allowCredentials: [], timeout: TIMEOUT_MS });
  const secret = crypto.randomBytes(24).toString("base64url");
  const c = await issuePasskeyChallenge({ challenge: options.challenge, purpose: "signin", binding: bindingOf(`browser:${secret}`), rpId });
  return { challengeId: c.id, options, secret };
}

/** Check a passkey's answer; the person it signs in, or PasskeyRefused. */
export async function finishSignIn(req: NextRequest, body: { challengeId?: unknown; credential?: unknown }, browserSecret: string | undefined): Promise<{ userId: string; passkey: Passkey }> {
  const { origin, rpId } = relyingParty(req);
  // Taken first, whatever follows: a challenge is never tried twice.
  const c = await takePasskeyChallenge(body.challengeId, "signin");
  if (!c || !browserSecret || c.binding !== bindingOf(`browser:${browserSecret}`) || c.rpId !== rpId) throw new PasskeyRefused("challenge");
  const response = body.credential as AuthenticationResponseJSON;
  if (!response || typeof response !== "object") throw new PasskeyRefused("shape");
  const pk = await findPasskeyByCredential(response.id);
  if (!pk || pk.rpId !== rpId) throw new PasskeyRefused("unknown-credential");
  // Discoverable: the authenticator names whose passkey it is, and it must be the row's.
  const handle = response.response?.userHandle;
  if (typeof handle !== "string" || Buffer.from(handle, "base64url").toString("utf8") !== pk.userId) throw new PasskeyRefused("user-handle");
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: c.challenge,
      expectedOrigin: origin,
      expectedRPID: rpId,
      credential: { id: pk.credentialId, publicKey: new Uint8Array(Buffer.from(pk.publicKey, "base64url")), counter: pk.counter, transports: pk.transports as AuthenticatorTransport[] },
      requireUserVerification: true,
    });
  } catch {
    throw new PasskeyRefused("assertion");
  }
  if (!verified.verified) throw new PasskeyRefused("assertion");
  if (!(await recordPasskeyUse(pk.id, pk.counter, verified.authenticationInfo.newCounter))) throw new PasskeyRefused("counter");
  return { userId: pk.userId, passkey: pk };
}
