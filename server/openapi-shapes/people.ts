// OpenAPI request/response schemas: /v1/auth/*, /v1/cli/*, /v1/me*, /v1/feedback, /v1/organization*, /v1/unsubscribe, /v1/support/*, /v1/avatars/*.
// Written from what each handler validates and answers (30 Oct 2026).

import { type Shape, type Schema, obj, str, bool, int, arr, OK, Notice } from "./kit.ts";

const nstr = (description?: string): Schema => ({ type: ["string", "null"], ...(description ? { description } : {}) });

/** Where a sign-in lands: the account, and its first workspace. */
const SignedIn = {
  tenant: str("the profile signed in to"),
  workspace: nstr("the organization's first project, where the dashboard opens; null when it has none"),
};

/** One live session, as server/sessions.ts listSessions keeps it. */
/** A support case, as the person who opened it reads it (platform support-cases.ts). */
const SupportCase = obj({
  id: str("sc_…"),
  number: { type: "integer", description: "what people call it by" },
  subject: str(),
  category: str("account | billing | technical | agents | models | security | other"),
  severity: str("low | normal | high | urgent"),
  status: str("open (waits on support) | pending (waits on you) | closed"),
  lastFrom: str("customer | support: whose message is the last"),
  answerDueAt: nstr("when support promised its first answer; null when none is promised or it was answered"),
  solved: { type: ["boolean", "null"], description: "what was said when it was closed" },
  openedBy: nstr("the member's address"),
  createdAt: str("ISO 8601"),
  updatedAt: str("ISO 8601"),
  closedAt: nstr("ISO 8601"),
}, ["id", "number", "subject", "category", "severity", "status", "lastFrom", "answerDueAt", "solved", "openedBy", "createdAt", "updatedAt", "closedAt"]);
const CaseFilesIn = arr(obj({ name: str("at most 120 characters"), type: str("image/png, image/jpeg, image/gif, image/webp, application/pdf, text/plain, text/csv or application/json"), data: str("the bytes as base64, at most 2 MB") }, ["name", "type", "data"]), "at most three; always handed out as downloads");
const SessionRow = obj({
  id: str(),
  userId: str(),
  tenant: str(),
  createdAt: str(),
  lastSeenAt: str(),
  expiresAt: str(),
  userAgent: nstr("the browser that signed in, as it said; null when it said nothing"),
  method: str("how the person signed in: password or email-code (a session from before it was recorded reads as password)"),
  isCurrent: { ...bool, description: "the session making this request" },
});

/** One mail category and this person's choice (platform email-preferences preferenceSummary). */
const MailPreferences = obj({
  email: str("the person these choices are for"),
  categories: arr(
    obj({
      category: str("the category's id, e.g. security | invites | billing | organization | run-alerts …"),
      label: str(),
      description: str(),
      required: { ...bool, description: "always sent; cannot be turned off" },
      why: str("for a required category: why it cannot be turned off"),
      perWorkspace: { ...bool, description: "it can be turned off for one project alone" },
      enabled: { ...bool, description: "organization-wide; always true for a required category" },
      workspaces: { type: "object", additionalProperties: { type: "boolean" }, description: "project → on/off where it differs from the organization-wide choice; empty unless perWorkspace" },
    }),
  ),
});

const OnboardingStep = obj({
  id: str("model | project | agent | run | success | secret | trigger | teammate | billing | cli"),
  title: str(),
  why: str(),
  href: str("where to do it, a dashboard path"),
  cli: str("the CLI's way to do it, when there is one"),
  done: bool,
  hidden: { ...bool, description: "this person hid the step from their card; always false for a key" },
});

/** A workspace's checklist (workspace-checklist-model.ts). */
const ChecklistItem = obj({
  id: str("run | trigger | owner | eval | notify"),
  title: str(),
  why: str(),
  href: str("where it is done, a dashboard path"),
  done: bool,
  hidden: { ...bool, description: "this person hid the item" },
});
const WorkspaceChecklist = obj({
  workspace: str(),
  items: arr(ChecklistItem),
  done: int,
  total: int,
  complete: { ...bool, description: "every item done" },
  dismissed: { ...bool, description: "this person hid the checklist for this project" },
  show: { ...bool, description: "whether the card is drawn: not dismissed, and an item is neither done nor hidden" },
});
const ChecklistPatch = obj(
  {
    project: str("the project whose checklist this changes"),
    dismissed: { ...bool, description: "true hides the whole checklist for you; false brings it back" },
    hide: arr(str(), "item ids to hide for you"),
    show: arr(str(), "item ids to bring back"),
  },
  ["project"],
);

const RunView = obj({ name: str("1 to 40 characters, unique"), query: str("a query string of the runs pages' filters, e.g. tool=web&tool_error=1") }, ["name", "query"]);
const Preferences = obj({
  theme: str("system | light | dark — system (the default) follows the computer"),
  runViews: arr(RunView, "saved run searches, at most 20"),
});

const Member = obj({
  id: str(),
  email: str(),
  createdAt: str(),
  owner: { ...bool, description: "holds the organization; there is exactly one" },
  role: str("owner | admin | editor | viewer"),
  workspaces: { type: ["array", "null"], items: str(), description: "the projects they may open; null for all. To a caller scoped to some projects, only the ones it may open too" },
});

export const SHAPES: Record<string, Shape> = {
  "POST /v1/auth/email": {
    body: obj(
      {
        password: str("your current password"),
        email: str("the new address"),
      },
      ["password", "email"],
    ),
    response: obj({
      ok: bool,
      from: str("the address the login has now"),
      to: str("the address asked for"),
      pending: { ...bool, description: "always true: nothing moved yet — the new address was mailed a link that makes the move (an install that sends no mail refuses with 409, code mail_not_configured)" },
      verificationSent: { ...bool, description: "the mail to the new address went out" },
      otherSessionsEnded: { ...int, description: "always 0: other sessions end at the click, not now" },
    }),
  },
  "POST /v1/auth/forgot": {
    body: obj({ email: str() }, ["email"]),
    response: obj({ ok: bool, message: str("always the same sentence, whatever the address") }),
  },
  "POST /v1/auth/login": {
    body: obj({ email: str(), password: str() }, ["email", "password"]),
    response: obj({
      ok: bool,
      mfa: { ...bool, description: "true: a second factor is on — no session yet; send challenge and a code to POST /v1/auth/mfa/verify" },
      challenge: str("with mfa: the five-minute token POST /v1/auth/mfa/verify takes"),
      ...SignedIn,
    }, ["ok"]),
  },
  "POST /v1/auth/login/code": {
    body: obj({ email: str("the address; or, in its place, phone"), phone: str("a proved mobile number in place of the address (FOL-531): texted by this host's brand's provider; 404 where this host texts none, 400 for a number it does not take") }),
    response: obj({ ok: bool }, ["ok"]),
  },
  "POST /v1/auth/login/code/verify": {
    body: obj({ email: str("the address the code was mailed to; or phone"), phone: str("the mobile number the code was texted to, in place of email (FOL-531)"), code: str("the six digits from the mail or text, from the browser that asked for them") }, ["code"]),
    response: obj({
      ok: bool,
      mfa: { ...bool, description: "true: a second factor is on — no session yet; send challenge and a code to POST /v1/auth/mfa/verify" },
      challenge: str("with mfa: the five-minute token POST /v1/auth/mfa/verify takes"),
      ...SignedIn,
    }, ["ok"]),
  },
  // Passkeys (FOL-766): WebAuthn options and answers are the browser's
  // JSON forms (@simplewebauthn), passed through as objects.
  "GET /v1/auth/passkeys": {
    response: obj({
      passkeys: arr(obj({ id: str(), name: str(), createdAt: str(), lastUsedAt: nstr(), here: { ...bool, description: "made for this site; a passkey made on another of the install's sites signs in there only" } }, ["id", "name", "createdAt", "here"])),
      fresh: { ...bool, description: "the session signed in within ten minutes: adding or removing a passkey is allowed now" },
    }, ["passkeys", "fresh"]),
  },
  "POST /v1/auth/passkeys": {
    body: obj({ challengeId: str("from POST /v1/auth/passkeys/register/options"), credential: { type: "object", description: "navigator.credentials.create's answer as JSON (RegistrationResponseJSON)" }, name: str("at most 64 characters, one line") }, ["challengeId", "credential"]),
    response: obj({ passkey: obj({ id: str(), name: str(), createdAt: str(), lastUsedAt: nstr(), here: bool }) }, ["passkey"]),
  },
  "POST /v1/auth/passkeys/register/options": {
    noBody: "the signed-in person is the one adding a passkey, on this site",
    response: obj({ challengeId: str(), options: { type: "object", description: "PublicKeyCredentialCreationOptionsJSON for navigator.credentials.create" } }, ["challengeId", "options"]),
  },
  "DELETE /v1/auth/passkeys/{id}": {
    noBody: "the path names the passkey",
    response: OK,
  },
  "POST /v1/auth/passkeys/signin/options": {
    noBody: "no address is asked: the passkey names its person",
    response: obj({ challengeId: str(), options: { type: "object", description: "PublicKeyCredentialRequestOptionsJSON for navigator.credentials.get" } }, ["challengeId", "options"]),
  },
  "POST /v1/auth/passkeys/signin/verify": {
    body: obj({ challengeId: str("from POST /v1/auth/passkeys/signin/options, in the browser that asked"), credential: { type: "object", description: "navigator.credentials.get's answer as JSON (AuthenticationResponseJSON)" } }, ["challengeId", "credential"]),
    response: obj({ ok: bool, ...SignedIn }, ["ok"]),
  },
  // Mobile numbers (FOL-531): a passwordless sign-up, and a number in Profile.
  "POST /v1/auth/signup/code": {
    body: obj({ email: str(), phone: str("required where this host's brand texts codes (the answer's phone: true); CloudAgent takes Iranian mobiles (09…), foldrun a number with its country code") }, ["email"]),
    response: obj({ ok: bool, phone: { ...bool, description: "this host took a mobile number: a code was texted to it beside the emailed one" } }, ["ok", "phone"]),
  },
  "POST /v1/auth/signup/code/verify": {
    body: obj({ email: str(), emailCode: str("the six digits from the mail"), phone: str("the number given at step one"), phoneCode: str("the six digits from the text") }, ["email", "emailCode"]),
    response: obj({ ok: bool, phone: { ...bool, description: "the number was recorded as this person's" }, ...SignedIn }, ["ok", "phone"]),
  },
  "GET /v1/auth/phone": {
    response: obj({
      available: { ...bool, description: "this host's brand texts codes: a number may be added here" },
      phone: nstr("the person's proved number, E.164"),
      fresh: { ...bool, description: "the session signed in within ten minutes: the number may be changed now" },
    }, ["available", "phone", "fresh"]),
  },
  "POST /v1/auth/phone": {
    body: obj({ phone: str("the number to add; a code is texted to it") }, ["phone"]),
    response: OK,
  },
  "DELETE /v1/auth/phone": {
    noBody: "the signed-in person's number is forgotten",
    response: OK,
  },
  "POST /v1/auth/phone/verify": {
    body: obj({ code: str("the six digits texted to the number") }, ["code"]),
    response: obj({ ok: bool, phone: str("the number, now the person's") }, ["ok", "phone"]),
  },
  "POST /v1/auth/logout": {
    noBody: "the session cookie says which session ends; nothing else is read",
    response: OK,
  },
  "POST /v1/auth/mfa/disable": {
    body: obj({ password: str(), code: str("six digits from the app, or one backup code") }, ["password", "code"]),
    response: OK,
  },
  "POST /v1/auth/mfa/enable": {
    body: obj({ enrol: str("the enrol token POST /v1/auth/mfa/setup answered"), code: str("six digits from the app") }, ["enrol", "code"]),
    response: obj({
      ok: bool,
      backup: arr(str(), "eight backup codes, shown exactly once"),
      otherSessionsEnded: { ...int, description: "the person's other sessions ended now; this browser keeps its own" },
    }),
  },
  "POST /v1/auth/mfa/setup": {
    noBody: "the signed-in person is the one enrolling; a fresh secret is drawn here",
    response: obj({
      secret: str("the TOTP secret, base32, for typing into an app by hand"),
      uri: str("the otpauth:// URI an app scans"),
      qr: str("a data: URL of a PNG QR code of uri"),
      enrol: str("a token carrying the sealed secret to POST /v1/auth/mfa/enable — nothing is stored until then"),
    }),
  },
  "POST /v1/auth/mfa/verify": {
    body: obj(
      {
        challenge: str("the token POST /v1/auth/login answered with mfa: true"),
        code: str("six digits from the app, or one backup code"),
      },
      ["challenge", "code"],
    ),
    response: obj({
      ok: bool,
      ...SignedIn,
      backupUsed: { ...bool, description: "present (true) when a backup code signed in; it is spent" },
    }),
  },
  "POST /v1/auth/name": {
    body: obj({
      firstName: nstr("at most 80 characters; null or empty clears it"),
      lastName: nstr("at most 80 characters; null or empty clears it"),
    }),
    response: OK,
  },
  "POST /v1/auth/password": {
    body: obj({ current: str("your current password"), next: str("at least 10 characters, not your email, not in a known breach") }, ["current", "next"]),
    response: obj({
      ok: bool,
      otherSessionsEnded: { ...int, description: "other browsers signed out; this one stays" },
      message: str("what happened, in a sentence"),
    }),
  },
  "POST /v1/auth/reset": {
    body: obj({ token: str("from the reset link"), password: str("the new password") }, ["token", "password"]),
    response: obj({
      ok: bool,
      organization: str(),
      signIn: { ...bool, description: "present (true) when a second factor is on: no session was made — sign in, and the login asks for the code" },
    }),
  },
  "GET /v1/auth/session": {
    response: obj({
      user: {
        ...obj({
          id: str(),
          email: str(),
          tenant: str(),
          role: str("owner | admin | editor | viewer"),
          avatar: nstr("the person's picture URL; null for none"),
          organizationAvatar: nstr("the organization's picture URL; null for none"),
          emailVerifiedAt: nstr(),
          mfaEnabled: bool,
          organizations: arr(obj({ tenant: str(), role: str("owner | admin | editor | viewer"), current: { ...bool, description: "the organization this session is for" } }), "every organization this login is in; a session is for one of them (POST moves it)"),
        }),
        type: ["object", "null"],
        description: "null when not signed in",
      },
      signupOpen: { ...bool, description: "there is a way in for a stranger to show: the install's first organization, free sign-up, or paid sign-up in effect (GET /v1/signup says which, for the public)" },
      hasUsers: { ...bool, description: "the install has at least one organization" },
    }),
  },
  "POST /v1/auth/session": {
    body: {
      oneOf: [
        obj({ organization: str("move this session to another organization you are in"), as: str("the user id the page showed as signed in; 412 when the browser is someone else now") }, ["organization"]),
        obj({ invite: str("join the organization this invite is for with the login you are signed in with, and move there"), as: str("the user id the page showed as signed in; 412 when the browser is someone else now") }, ["invite"]),
      ],
    },
    response: obj({ ok: bool, tenant: str("the organization the new session is for") }, ["ok", "tenant"]),
  },
  "GET /v1/auth/identities": {
    response: obj(
      {
        identities: arr(
          obj(
            {
              provider: str("github, or gitlab:<host> — what DELETE takes back"),
              kind: str("github | gitlab"),
              host: str("github.com, or the GitLab's host"),
              subject: str("the provider's own id for you — what DELETE takes back"),
              login: nstr("your name at the provider when it was linked"),
              linkedAt: str("ISO time"),
            },
            ["provider", "kind", "host", "subject", "login", "linkedAt"],
          ),
          "oldest first",
        ),
        keepsLast: { ...bool, description: "true: this install cannot mail a sign-in code, so the last link cannot be removed" },
      },
      ["identities", "keepsLast"],
    ),
  },
  "DELETE /v1/auth/identities": {
    body: obj({ provider: str("as GET lists it"), subject: str("as GET lists it") }, ["provider", "subject"]),
    response: obj({ ok: bool, removed: bool, endedSessions: int }, ["ok", "removed", "endedSessions"]),
  },
  "GET /v1/auth/sessions": {
    response: obj({
      revocable: { ...bool, description: "false: this install keeps no session rows, so it cannot list or end them (sessions is then empty)" },
      current: nstr("the id of the session making this request"),
      sessions: arr(SessionRow, "live sessions, most recently seen first"),
    }),
  },
  "DELETE /v1/auth/sessions": {
    body: obj({
      id: str("end this one session — never the one asking (use sign out)"),
      others: { ...bool, description: "true: end every session but the one asking; id is then ignored" },
    }),
    response: obj({ ok: { ...bool, description: "false when no live session of yours had that id" }, ended: int }),
  },
  "POST /v1/auth/signup": {
    body: obj(
      {
        email: str(),
        password: str("at least 10 characters, not your email, not in a known breach"),
        organization: str("the new organization's name; required unless invite is given (an invite decides the organization)"),
        invite: str("the token from an invite link"),
        setup: str("the install's setup token (FOLDRUN_SETUP_TOKEN), for its first organization"),
      },
      ["email", "password"],
    ),
    response: obj({ ok: bool, ...SignedIn, workspace: str("where the dashboard opens; a new organization gets one called home") }),
  },
  "POST /v1/auth/timezone": {
    body: obj({ timezone: nstr("an IANA zone, e.g. Australia/Sydney; null goes back to the browser's") }, ["timezone"]),
    response: obj({ ok: bool, timezone: nstr() }),
  },
  "GET /v1/auth/verify": {
    query: [{ name: "token", description: "from a confirmation or email-change link mailed before 25 Nov 2026" }],
    status: "303",
    media: {
      type: "text/html",
      description: "A redirect (303) to /verify?token=…, the page that asks: opening a link changes nothing (FOL-319)",
    },
  },
  "POST /v1/auth/verify": {
    body: obj({ token: str("from the confirmation mail, or the email-change link mailed to the new address") }, ["token"]),
    status: "303",
    media: {
      type: "text/html",
      description: "A redirect (303): to /dashboard?verified=1 once the address is verified (and, for an email-change link, the login moved), else to /login?verify=invalid (a form sign-up whose seat the places outran: /signup?verify=full)",
    },
  },
  "POST /v1/auth/verify/resend": {
    noBody: "the confirmation goes to the signed-in person's own address",
    response: obj({ ok: bool, already: { ...bool, description: "present (true) when the address is already verified; nothing is sent" } }),
  },
  "GET /v1/avatars/{kind}/{id}": {
    media: {
      type: "image/*",
      description: "the picture's bytes — image/png, image/jpeg or image/webp; cached for a year (a new picture has a new URL). kind is user | workspace | account",
    },
  },
  "PUT /v1/avatars/{kind}/{id}": {
    noBody: "the body is the image's raw bytes, not JSON — a PNG, JPEG or WebP of at most 1 MB, told apart by its bytes, not its Content-Type",
    response: obj({ ok: bool, url: nstr("the new picture's URL, its version in the query") }),
  },
  "DELETE /v1/avatars/{kind}/{id}": {
    response: obj({ ok: bool, removed: { ...bool, description: "false when there was no picture" } }),
  },
  "GET /v1/cli/authorize": {
    query: [{ name: "code", description: "the XXXX-XXXX code `foldrun login` printed" }, { name: "peek", description: "1: the page asking which kind of request a link names, before anything is typed (not logged as a lookup)" }],
    response: obj({
      code: str("the code, normalised"),
      hostname: str("the machine that asked, as the CLI named it"),
      expiresAt: str("when the request lapses"),
      status: str("pending | approving | approved | denied"),
      createdAt: str("when the CLI asked"),
      requestedFrom: nstr("the network the CLI asked from, coarsened (a.b.c.0/24 or an IPv6 /48); null when not known"),
      requestedCountry: nstr("two-letter country of that request, when the install sits behind Cloudflare; null otherwise"),
      sameNetwork: { type: ["boolean", "null"], description: "the browser looking is on the network that asked; null when either side is not known" },
      approveBy: str("the request can be approved until then — ten minutes after it was made"),
      modelAccess: obj({
        offered: { ...bool, description: "the signed-in person looking may let this sign-in also call foldrun's models (an admin of every project, on the hosted platform); false when no one is signed in" },
        capUsd: { type: ["number", "null"] },
        dailyUsd: { type: ["number", "null"], description: "the most its model calls may spend per UTC day, USD" },
        walletUsd: { type: ["number", "null"], description: "the most bought credits may pay for them over the key's life, USD; null: the organization's own terms; the plan pays first" },
        oneWallet: { ...bool, description: "true: this organization pays for everything from one wallet of credits; absent on older terms" },
      }),
    }, ["code", "hostname", "expiresAt", "status", "createdAt", "requestedFrom", "requestedCountry", "sameNetwork", "approveBy"]),
  },
  "POST /v1/cli/authorize": {
    body: obj(
      {
        code: str("the XXXX-XXXX code `foldrun login` printed"),
        decision: str("approve | deny; omitted, approve. Approving a request more than ten minutes old is refused with 410"),
        models: { ...bool, description: "with approve: the person's yes to model access (the limits GET shows) — the same key may also call foldrun's models; omitted or false, a platform key only. Ignored for a person who may not give it" },
        shown: { ...obj({ role: str() }), description: "the role the consent page showed; 412 when the person's role has changed since" },
        request: str("an app's OAuth sign-in: the sealed request /v1/signin/authorize put in the page's address; required to approve one, refused (410) when altered, another sign-in's or older than ten minutes"),
      },
      ["code"],
    ),
    response: obj({ ok: bool, status: str("approved | denied"), redirect: str("with request: where the browser goes next — the app's redirect with the authorization code, or error=access_denied, and its state") }),
  },
  "POST /v1/cli/login": {
    body: obj({ hostname: str("the machine asking, for the key's label; letters, digits, . _ - and at most 64 kept; omitted, unknown") }),
    response: obj({
      id: str("the secret the CLI polls GET /v1/cli/login/{id} with — never show it"),
      code: str("XXXX-XXXX, what the person confirms"),
      verifyUrl: str("the page the person confirms on"),
      expiresAt: str("eleven minutes from now: poll until then — the request can be approved for ten minutes (`approveBy` on GET /v1/cli/authorize), and a key approved at the end is kept a minute more to be collected"),
      interval: { ...int, description: "seconds to wait between polls" },
    }),
  },
  "POST /v1/cli/organization": {
    body: obj(
      {
        organization: str("the other organization, one the same person is a member of; not the asking key's own"),
        hostname: str("the machine asking, for the key's label; letters, digits, . _ - and at most 64 kept; omitted, unknown"),
      },
      ["organization"],
    ),
    response: obj({
      key: str("a `foldrun login` key of that organization, at the person's role and projects there (an owner's is an admin) — answered once"),
      organization: str(),
      email: str("the person"),
      role: str("admin | editor | viewer"),
      workspaces: { type: ["array", "null"], items: str(), description: "the projects it may open; null for all" },
      expiresAt: nstr("no later than the asking key's own end, at most 90 days; renewed as every `foldrun login` key is"),
    }),
  },
  "GET /v1/auth/providers": {
    response: obj({ providers: arr(obj({ id: str("github | gitlab"), name: str("GitHub | GitLab") }, ["id", "name"]), "only those this host's brand has a registration for") }, ["providers"]),
  },
  "POST /v1/auth/providers/{provider}/device": {
    body: obj({ hostname: str("the machine asking, for the key's label; omitted, unknown") }),
    response: obj(
      {
        device: str("sealed: what step two posts back — never show it"),
        user_code: str("what the person enters at the provider"),
        verification_uri: str("the provider's page to enter it on"),
        verification_uri_complete: str("the same with the code filled in, where the provider gives one"),
        interval: { ...int, description: "seconds to wait between polls" },
        expires_in: { ...int, description: "seconds the code lives" },
      },
      ["device", "user_code", "verification_uri"],
    ),
  },
  "POST /v1/auth/providers/{provider}/device/token": {
    body: obj({
      device: str("from step one: poll with it"),
      challenge: str("from an mfa_required answer, with code"),
      code: str("with challenge: six digits from the authenticator, or a backup code"),
    }),
    response: obj(
      {
        status: str("pending | approved | mfa_required"),
        interval: { ...int, description: "with pending: the provider asked to slow down to this many seconds" },
        challenge: str("with mfa_required: post it back with the authenticator's code"),
        token: str("with approved: the new API key, the same kind `foldrun login` mints — answered once"),
        organization: str("with approved"),
        email: str("with approved"),
        role: str("with approved: the key's role, the person's own (an owner's is admin)"),
      },
      ["status"],
    ),
  },
  "GET /v1/signin/authorize": {
    query: [
      { name: "response_type", description: "code", required: true },
      { name: "client_id", description: "the CLI's client id (server/oauth-sign-in.ts CLI_CLIENT_ID)", required: true },
      { name: "redirect_uri", description: "http://localhost:<port>/callback (or 127.0.0.1, [::1]), or the dashboard's /cli/callback", required: true },
      { name: "code_challenge", description: "PKCE, S256: 43 characters of base64url", required: true },
      { name: "code_challenge_method", description: "S256", required: true },
      { name: "state", description: "the app's own; echoed back, at most 512 characters", required: true },
      { name: "scope", description: "read and not needed: the key is at the person's role" },
      { name: "hostname", description: "the machine asking, for the key's label" },
    ],
    status: "302",
    media: { type: "text/plain", description: "A redirect (302) to the dashboard's /cli/authorize with the sign-in's code and the sealed request; a bad client_id or redirect_uri is a 400 OAuth error, other faults go back to the redirect as error=" },
  },
  "POST /v1/signin/device": {
    noBody: "Claude Desktop sends a form with no client id; nothing in it is read",
    response: obj(
      {
        device_code: str("the secret the app polls POST /v1/signin/token with — never show it"),
        user_code: str("XXXX-XXXX, what the person compares"),
        verification_uri: str("on the address the app was given: /v1/signin/verify"),
        verification_uri_complete: str("the same with the code: the approval page opens with it filled in"),
        expires_in: { ...int, description: "seconds to keep polling: the row's eleven minutes, a minute past the ten it can be approved in" },
        interval: { ...int, description: "seconds to wait between polls" },
      },
      ["device_code", "user_code", "verification_uri", "expires_in", "interval"],
    ),
  },
  "GET /v1/signin/verify": {
    query: [{ name: "code", description: "the device sign-in's user code, carried to the page" }],
    status: "302",
    media: { type: "text/plain", description: "A redirect (302) to the dashboard's /cli/authorize" },
  },
  "POST /v1/signin/token": {
    body: obj(
      {
        grant_type: str("authorization_code | urn:ietf:params:oauth:grant-type:device_code"),
        code: str("authorization_code: from the redirect"),
        code_verifier: str("authorization_code: PKCE, the verifier of the challenge sent"),
        redirect_uri: str("authorization_code: the one sent to /v1/signin/authorize"),
        client_id: str("authorization_code: the CLI's"),
        state: str("read and not needed"),
        device_code: str("the device grant: from POST /v1/signin/device"),
      },
      ["grant_type"],
    ),
    response: obj(
      {
        access_token: str("a new API key, on the API keys page as `cli · <machine>` or `Claude Desktop` — answered once"),
        token_type: str("Bearer"),
        expires_in: { ...int, description: "seconds until the key ends: 90 days for the CLI, 30 for Claude Desktop" },
        scope: str(),
        email: str("the person who approved"),
        organization: obj({ email_address: str(), organization: str("the organization the key is for"), role: str("the key's role, the person's own (an owner's is admin)") }),
      },
      ["access_token", "token_type"],
    ),
  },
  "POST /v1/signin/revoke": {
    body: obj({ token: str("the key a sign-in gave this app"), token_type_hint: str("access_token") }, ["token"]),
    response: obj({}),
  },
  "GET /v1/cli/login/{id}": {
    response: obj(
      {
        status: str("pending | denied | expired | approved"),
        token: str("with approved: the new API key — answered once; the request is gone after"),
        organization: str("with approved"),
        email: str("with approved: the person who approved"),
        role: str("with approved: the key's role, the person's own"),
      },
      ["status"],
    ),
  },
  "GET /v1/me/shared": {
    response: obj({
      sessions: arr(
        obj({
          organization: str(),
          project: str(),
          current: { ...bool, description: "the organization the asking credential is for" },
          revision: int,
          busy: { type: ["object", "null"], description: "who is running a turn now", properties: { by: str(), mine: bool } },
          lastAt: { type: ["string", "null"], description: "the newest thing that happened in it" },
          joinedAt: { type: ["string", "null"], description: "when you joined it; null: you have not" },
          seenAt: { type: ["string", "null"], description: "when you last looked; null: never" },
          unseen: { ...int, description: "what others did after you last looked: turns sent and ended, revisions published, joins" },
          unseenBy: arr(str(), "who did it, the most recent first, at most five, by name"),
        }),
        "every shared session you may read, in every organization you are in, the most recently active first",
      ),
    }),
  },
  "GET /v1/me": {
    response: obj({
      organization: str(),
      brand: str("the organization's home brand, the site it signed up on: foldrun | cloudagent. Every organization made before CloudAgent is foldrun"),
      owner: nstr("the organization owner's email"),
      role: str("owner | admin | editor | viewer"),
      workspaces: { type: ["array", "null"], items: str(), description: "the projects the caller may open; null for all" },
      actor: obj({
        kind: str("user | key"),
        email: str("kind user: the person"),
        id: str("kind key: the key's id"),
        label: nstr("kind key"),
        prefix: nstr("kind key: the start of the key, for telling keys apart"),
        createdBy: nstr("kind key: who minted it"),
        createdAt: nstr("kind key"),
        expiresAt: nstr("kind key: when it stops working; null for never"),
        origin: nstr("kind key: cli-login for a key `foldrun login` minted, cli-minted for one it made, else null"),
        modelAccess: {
          ...obj({ capUsd: { type: ["number", "null"] }, dailyUsd: { type: ["number", "null"] }, walletUsd: { type: ["number", "null"] } }),
          type: ["object", "null"],
          description: "kind key: the limits within which this same key may call foldrun's models; null when it opens the platform API alone",
        },
      }, ["kind"]),
      modelsUrl: nstr("where model calls go (the gateway's base, for ANTHROPIC_BASE_URL); null where this install has none"),
      notice: Notice,
      person: {
        ...obj({
          email: str(),
          firstName: nstr(),
          lastName: nstr(),
          timezone: nstr("an IANA zone; null: the browser's"),
        }),
        type: ["object", "null"],
        description: "the person this credential is — a signed-in session, or the one behind a `foldrun login` key; null for any other key and support's view",
      },
    }),
  },
  "GET /v1/me/inbox": {
    query: [
      { name: "bucket", description: "mine | started | organization | all; omitted, mine and started" },
      { name: "kind", description: "approval | question | issue | proposal | run" },
      { name: "project", description: "one project's items" },
      { name: "dismissed", description: "1: the items you set aside, instead of the rest" },
    ],
    response: obj({
      person: str("whose inbox — a key's is the person who minted it"),
      items: arr(
        obj({
          id: str(),
          kind: str("approval | question | issue | proposal | run"),
          question: str("a question's id, what POST …/runs/<id>/answer takes as question"),
          gate: str("an approval's id, what POST …/runs/<id>/approve takes as gate"),
          bucket: str("mine | started | organization"),
          why: str("why it is in that bucket, in a few words"),
          workspace: str(),
          title: str(),
          detail: str(),
          at: str("when it started waiting"),
          href: str("where to act on it, a dashboard path including #step-N for browser questions"),
          browser: obj({ available: bool, deadlineAt: str("ISO 8601") }),
          read: bool,
          dismissed: bool,
        }),
      ),
      counts: obj(
        { mine: int, started: int, organization: int, unread: { ...int, description: "unread of mine and started — the top bar's count" } },
        ["mine", "started", "organization", "unread"],
      ),
    }),
  },
  "POST /v1/me/inbox": {
    body: obj(
      {
        id: str("one item; or ids"),
        ids: arr(str(), "items, at most 200"),
        action: str("read | unread | dismiss | restore — your own view only: dismissing never decides a gate or resolves an issue"),
      },
      ["action"],
    ),
    response: obj({ ok: bool, read: { ...int, description: "items you have read, in all" }, dismissed: { ...int, description: "items you have set aside, in all" } }),
  },
  "GET /v1/me/invites": {
    response: obj({
      invites: arr(
        obj({
          id: str(),
          organization: str("the organization it invites you to"),
          role: str("viewer | editor | admin"),
          workspaces: { type: ["array", "null"], items: str(), description: "null for every project" },
          invitedBy: str("who made it"),
          createdAt: str(),
          expiresAt: str(),
          path: str("the invite's page"),
        }),
      ),
    }),
  },
  "POST /v1/me/invites/{id}": {
    body: obj({ action: str("join | decline") }, ["action"]),
    response: obj({
      ok: bool,
      joined: bool,
      declined: bool,
      organization: str(),
      role: str("the role you joined with"),
      workspaces: { type: ["array", "null"], items: str(), description: "null for every project" },
    }),
  },
  "POST /v1/feedback": {
    body: obj({
      kind: { type: "string", enum: ["feedback", "bug", "crash"] },
      text: str("what the person says, at most 4,000 characters; required for feedback and bug, optional for crash"),
      client: obj({ name: str("at most 40 characters, e.g. koder"), version: str("at most 40 characters"), os: str("at most 80 characters"), runtime: str("at most 80 characters") }, ["name", "version"]),
      context: { type: "object", additionalProperties: true, description: "free-form JSON (timings, an error message, a stack, the turn's steps), at most 16,384 bytes serialized: 413 past it" },
      requestId: str("the request-id of a call the report is about, at most 128 characters"),
    }, ["kind", "client"]),
    status: "201",
    response: obj({ id: str("the report's id (fb_…)"), receivedAt: str("ISO 8601") }, ["id", "receivedAt"]),
  },
  "GET /v1/feedback": {
    query: [{ name: "limit", description: "how many, 1–100 (default 20)" }],
    response: obj({
      feedback: arr(obj({
        id: str(),
        kind: str("feedback | bug | crash"),
        text: nstr(),
        client: obj({ name: str(), version: str(), os: str(), runtime: str() }, ["name", "version"]),
        status: str("new | seen | closed: how the foldrun organization has it"),
        receivedAt: str("ISO 8601"),
      }, ["id", "kind", "text", "client", "status", "receivedAt"]), "what you sent, newest first, without its context"),
    }, ["feedback"]),
  },
  "GET /v1/support-cases": {
    query: [{ name: "status", description: "open | pending | closed" }, { name: "limit", description: "how many, 1–100 (default 50)" }, { name: "before", description: "the id of the last case of the page before" }],
    response: obj({ cases: arr(SupportCase, "the last changed first"), more: bool }, ["cases", "more"]),
  },
  "POST /v1/support-cases": {
    body: obj({
      subject: str("3 to 200 characters"),
      category: { type: "string", enum: ["account", "billing", "technical", "agents", "models", "security", "other"] },
      severity: { type: "string", enum: ["low", "normal", "high", "urgent"], description: "normal when absent" },
      body: str("the message, at most 20,000 characters"),
      files: CaseFilesIn,
    }, ["subject", "category", "body"]),
    status: "201",
    response: obj({ case: SupportCase }, ["case"]),
  },
  "GET /v1/support-cases/{id}": {
    response: obj({
      case: SupportCase,
      messages: arr(obj({
        id: str(),
        from: str("customer | support"),
        author: nstr("the member's address; null for support and for a key with no person"),
        body: str(),
        files: arr(obj({ id: str(), name: str(), type: str(), size: { type: "integer" } }, ["id", "name", "type", "size"])),
        createdAt: str("ISO 8601"),
      }, ["id", "from", "author", "body", "files", "createdAt"]), "oldest first"),
    }, ["case", "messages"]),
  },
  "POST /v1/support-cases/{id}/messages": {
    body: obj({ body: str("the message, at most 20,000 characters"), files: CaseFilesIn }, ["body"]),
    status: "201",
    response: obj({ case: SupportCase }, ["case"]),
  },
  "POST /v1/support-cases/{id}/close": {
    body: obj({ solved: { type: "boolean", description: "whether it was solved; leave it out to say nothing" } }),
    response: obj({ case: SupportCase }, ["case"]),
  },
  "GET /v1/support-cases/{id}/files/{fileId}": {
    media: { type: "*/*", schema: { type: "string", format: "binary" }, description: "the file, always an attachment (nosniff)" },
  },
  "POST /v1/support-cases/{id}/reopen": { noBody: "the path names the case; a message goes to its messages", response: obj({ case: SupportCase }, ["case"]) },
  "GET /v1/me/notifications": { response: MailPreferences },
  "PATCH /v1/me/notifications": {
    body: obj({
      category: str("one change: the category's id"),
      enabled: bool,
      project: nstr("only for this project (a per-project category); omitted or null, organization-wide"),
      preferences: arr(obj({ category: str(), enabled: bool, project: nstr() }, ["category", "enabled"]), "several changes at once, in place of category/enabled/project"),
    }),
    response: MailPreferences,
  },
  "GET /v1/me/onboarding": {
    query: [{ name: "project", description: "add that project's checklist to the answer; 404 for a project outside the caller's scope or that does not exist" }],
    response: obj({
      steps: arr(OnboardingStep),
      done: int,
      total: int,
      complete: bool,
      next: { ...OnboardingStep, type: ["object", "null"], description: "the first step not done; null when all are" },
      upNext: { ...OnboardingStep, type: ["object", "null"], description: "the first step neither done nor hidden by this person; null when none is left" },
      hidden: arr(str(), "the step ids this person hid; empty for a key"),
      dismissed: { ...bool, description: "this person hid the card; always false for a key" },
      dismissedAt: nstr(),
      welcomedAt: nstr("when this person first opened the welcome flow; null before, and for a key"),
      checklist: { ...WorkspaceChecklist, description: "with ?project=: that project's checklist (absent otherwise)" },
    }),
  },
  "PATCH /v1/me/onboarding": {
    body: obj({
      dismissed: { ...bool, description: "true hides the card for you; false brings it back" },
      welcomed: { ...bool, description: "true records that you have seen the welcome flow (the home page stops sending you there)" },
      hide: arr(str(), "step ids to hide from your card"),
      show: arr(str(), "step ids to bring back"),
      checklist: ChecklistPatch,
    }),
    response: obj({
      ok: bool,
      dismissed: bool,
      dismissedAt: nstr(),
      welcomedAt: nstr(),
      hidden: arr(str()),
      checklist: obj({ dismissedAt: str(), hidden: arr(str()) }),
    }),
  },
  "GET /v1/me/preferences": { response: Preferences },
  "PATCH /v1/me/preferences": {
    body: obj({
      theme: str("system | light | dark"),
      runViews: arr(RunView, "the whole list, replaced; at most 20"),
    }),
    response: Preferences,
  },
  "GET /v1/organization": {
    response: obj({ members: arr(Member) }),
  },
  "PATCH /v1/organization/members/{id}": {
    body: obj({
      role: str("admin | editor | viewer — owner is transferred, not set (POST /v1/organization/transfer)"),
      projects: { type: ["array", "null"], items: str(), description: "the projects they may open; null for all — never wider than your own" },
    }),
    response: obj({
      ok: bool,
      role: str("their role now"),
      workspaces: { type: ["array", "null"], items: str(), description: "their projects now; null for all" },
    }),
  },
  "DELETE /v1/organization/members/{id}": {
    response: OK,
  },
  "POST /v1/organization/transfer": {
    body: obj(
      {
        to: str("the member id who becomes the owner"),
        password: str("the owner's current password"),
        code: str("six digits from the app, or a backup code — required when two-step sign-in is on"),
      },
      ["to", "password"],
    ),
    response: OK,
  },
  "POST /v1/unsubscribe": {
    query: [{ name: "token", description: "the signed token from the List-Unsubscribe URL; or sent in the body" }],
    body: obj({
      token: str("as JSON, when it is not in the query. A mail client's one-click POST is the form body List-Unsubscribe=One-Click with the token in the query; the confirmation page posts a form with token and from=page, and is answered 303 back to /unsubscribe"),
    }),
    response: obj({
      ok: bool,
      category: str("the mail category turned off"),
      workspace: nstr("the project it was turned off for; null for organization-wide"),
    }),
  },
};
