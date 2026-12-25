// OpenAPI request/response schemas: /v1/billing*, /v1/keys*, /v1/secrets*, /v1/oauth/*, team shelves, /v1/identity.
// Written from what each handler validates and answers (30 Oct 2026).

import { DocumentMetadata, type Schema, type Shape, obj, str, bool, int, arr, nullable, OK, FileEncoding, SkillArchiveBody, skillImportAnswer, SkillImportQuery } from "./kit.ts";

const num = { type: "number" };

/** Who the invoices are made out to — platform billing-details.ts. */
const BillingAddress = obj(
  {
    line1: str(), line2: str(), city: str(), state: str(), postcode: str(),
    country: str("ISO 3166-1 alpha-2, upper case: AU"),
  },
  ["line1", "country"],
);
const BillingDetails = obj(
  {
    legalName: str("who the invoice is made out to"),
    email: str("where Stripe sends invoices and receipts"),
    abn: str("an Australian Business Number, 11 digits, stored without spaces"),
    address: BillingAddress,
    updatedAt: str(),
    updatedBy: str(),
  },
  ["legalName"],
);

const AutoTopUp = obj(
  {
    enabled: bool,
    thresholdUsd: { ...num, description: "refill when the balance falls below this; above 0" },
    amountUsd: { ...num, description: "what one refill charges: at least the least top-up (topUp.minUsd on GET), at most topUp.maxUsd when set" },
  },
  ["thresholdUsd", "amountUsd"],
);

const Waived = arr(str("models | compute | network"));

/** A ledger line as an account sees it: never `cost` (the platform's
 *  provider bill — the margin is derivable from it). */
const ledgerLine = (extra: Record<string, Schema> = {}): Schema => ({
  ...obj({
    t: str("when, ISO"),
    kind: str("topup | run | adjustment | grant | expire"),
    usd: { ...num, description: "positive credits the organization, negative spends it; for a run, the charge" },
    meter: obj({ steps: int, computeSecs: num, netBytes: int, netInBytes: int, netOutBytes: int }),
    split: { ...obj({ modelUsd: num, computeUsd: num, networkUsd: num }), description: "the charge in its parts; they sum to -usd. Absent on older lines" },
    waived: Waived,
    workspace: str(), runId: str(), flow: str(), note: str(),
    key: str("the once-only handle: run:<id>, grant:<marker>, …"),
    reason: str("usage | pod | fee | checkout | auto-topup | manual | operator | refund | dispute | dispute-won | plan | trial | welcome | grant-expired | credits-expired"),
    pricingVersion: int,
    ...extra,
  }),
  additionalProperties: true,
});

const OAuthClientConfig = obj(
  {
    authorize_url: str("https"),
    token_url: str(),
    client_id: str(),
    client_secret: str("write-only, never returned; empty for a public app, which then needs PKCE"),
    scopes: str("the default scopes, space-separated"),
    authorize_extra: { type: "object", additionalProperties: { type: "string" }, description: "extra authorize-URL params (Google: access_type=offline, prompt=consent)" },
    pkce: { ...bool, description: "S256 PKCE, on unless false" },
    issuer: str("the authorization server's issuer; the callback's iss must equal it"),
    token_auth: { type: "string", enum: ["client_secret_post", "client_secret_basic", "none", "private_key_jwt", "tls_client_auth", "self_signed_tls_client_auth"], description: "how the app authenticates at the token endpoint: the form body (absent — the default), HTTP Basic (Notion, Spotify, Reddit, Zoom), none for a public app, or private_key_jwt (a JWT signed with client_assertion_key)" },
    client_assertion_key: str("private_key_jwt: the private key, PEM or JWK — write-only, sealed, never returned"),
    client_assertion_kid: str("private_key_jwt: the key id; default the JWK thumbprint"),
    client_assertion_alg: str("ES256 | ES384 | RS256 | PS256 | EdDSA; default from the key"),
    client_assertion_cert: str("private_key_jwt: the key's certificate, PEM (Microsoft Entra names keys by x5t)"),
    generate_key: { ...bool, description: "private_key_jwt with no key: foldrun makes one (EC P-256); the answer's public_jwk is what the provider registers" },
    dpop: { ...bool, description: "DPoP-bound tokens (RFC 9449): each connection made from it gets its own key; use it through a site binding, where the egress proxy signs each call" },
    tls_client_cert: str("tls_client_auth: the client certificate, PEM (listed)"),
    tls_client_key: str("tls_client_auth: its private key, PEM — write-only, sealed"),
    tls_client_passphrase: str("tls_client_auth: the key's passphrase — write-only, sealed"),
    iss_parameter: { ...bool, description: "with issuer: whether the server sends iss on every authorization response (RFC 9207); false lets a callback without iss through, one with iss must still match" },
    revocation_url: str("the provider's revocation endpoint (RFC 7009): a deleted or replaced connection's tokens are revoked there"),
    device_url: str("the device authorization endpoint (RFC 8628)"),
    par_url: str("the pushed authorization request endpoint (RFC 9126)"),
  },
  ["authorize_url", "token_url", "client_id"],
);

/** What starting a consent answers: the provider's authorize URL for a
 *  browser, or the hand-off page a signed-in person accepts first for a key. */
const ConsentStart = obj(
  {
    ok: bool,
    url: str("the provider's authorize URL (a browser session), or the dashboard's hand-off page /dashboard/connect/<id> (an API key)"),
    handoff: { ...bool, description: "true when url is the hand-off page" },
  },
  ["ok", "url"],
);

const libraryKind = "tools | hooks | knowledge | memory | skills";


// foldrun.ir's storefront calls (3 Nov 2026): HMAC-signed, not for people.
// Every route here is signed by the storefront rather than keyed:
// X-Foldrun-Partner, X-Foldrun-Timestamp, X-Foldrun-Signature (v1=HMAC-SHA256
// over timestamp, method, path and body) — server/partner-topups.ts.
const PartnerOrder = obj({
  id: str("ptu_…"), label: str("the masked organization line the customer confirmed"),
  usd: num, toman: int, rial: { ...int, description: "toman × 10, the amount sent to the gateway" }, tomanPerUsd: int,
  status: str("pending | credited | failed"),
  authority: { type: ["string", "null"] }, refId: { type: ["string", "null"], description: "the gateway's receipt" },
  plan: { type: ["string", "null"], description: "the coding plan this payment is for, pro or max" },
  planStatus: str("none | pending | activating | active | failed"),
  expiresAt: str(), creditedAt: { type: ["string", "null"] },
});
const UnsettledOrder = obj({
  id: str("ptu_…"), authority: str("the gateway's session to verify"), usd: num, toman: int, rial: int,
  status: str("pending | failed"), plan: { type: ["string", "null"] }, createdAt: str(), expiresAt: str(),
});
const PARTNER_TOPUPS: Record<string, Shape> = {
  "GET /v1/billing/partner/topups/rate": {
    response: obj({ tomanPerUsd: int, setAt: { type: ["string", "null"], description: "when the operator saved it" }, min: num, max: num }),
  },
  "POST /v1/billing/partner/topups/quote": {
    body: obj({ organization: str("a sign-in email or the organization id"), usd: num }, ["organization", "usd"]),
    response: obj({ organization: obj({ label: str() }), usd: num, toman: int, rial: int, tomanPerUsd: int, setAt: { type: ["string", "null"] } }),
  },
  "POST /v1/billing/partner/topups": {
    status: "201",
    body: obj({
      organization: str(), usd: num, toman: { ...int, description: "the figure the customer was shown; 409 with a new quote when the rate moved" },
      plan: obj({ plan: { type: "string", enum: ["starter", "pro", "max", "ultra"] } as Schema, newOnly: bool, maxUsd: num }, ["plan"]),
    }, ["organization", "usd", "toman"]),
    response: obj({ order: PartnerOrder }),
  },
  "GET /v1/billing/partner/topups": { response: obj({ orders: arr(UnsettledOrder, "the storefront's orders with a gateway session and no credit yet, oldest first") }) },
  "GET /v1/billing/partner/topups/{id}": { response: obj({ order: PartnerOrder }) },
  "POST /v1/billing/partner/topups/{id}/authority": { body: obj({ authority: str("the gateway's session id") }, ["authority"]), response: obj({ order: PartnerOrder }) },
  "POST /v1/billing/partner/topups/{id}/paid": {
    body: obj({ authority: str(), refId: str(), cardPan: str("masked by the gateway"), fee: { ...int, description: "Rial" } }, ["authority", "refId"]),
    response: obj({ order: PartnerOrder, credited: { ...bool, description: "false when an earlier call already credited it" } }),
  },
  "POST /v1/billing/partner/topups/{id}/failed": { body: obj({ reason: str() }), response: obj({ order: PartnerOrder }) },
  "POST /v1/billing/partner/signups": {
    status: "202",
    body: obj({ email: str("the address to open an organization for"), ip: str("the customer's address, for the per-address limit"), next: str("charge | plans — where the link returns the customer (default charge)"), plan: { type: "string", enum: ["starter", "pro", "max", "ultra"], description: "with next: plans, the size the customer chose" } as Schema }, ["email"]),
    response: obj({ status: str("sent: the link is mailed; exists: the address already has a login (answered 200)") }),
  },
};

// One wallet, everything in credits (owner LOCK, 24 Dec 2026). The same
// object on GET /v1/usage, /v1/organization/usage, /v1/billing and its wallet.
const num1 = (description: string): Schema => ({ type: "number", description });
const NewTerms = "Absent on an organization whose plan is still on the older terms, and until one wallet is on sale.";
export const OneWalletProps: Record<string, Schema> = {
  leftCredits: num1("what can still be spent: the subscription's part and the top-ups together, never below zero"),
  subscription: { type: ["object", "null"], description: "the running period's credits; null without a subscription", properties: { leftCredits: num, ofCredits: num, endsAt: str("ISO time: unspent credits end then") }, required: ["leftCredits", "ofCredits", "endsAt"] },
  topUp: obj({ leftCredits: num1("below zero: owed"), nextEndsAt: { type: ["string", "null"], description: "the soonest date some of them end; null when none does" }, nextEndsCredits: { type: ["number", "null"], description: "how much ends then" } }),
  week: { type: ["object", "null"], description: "what this week may still use of the period's credits; null without a subscription", properties: { leftCredits: num, ofCredits: num, resetsAt: str("ISO time") }, required: ["leftCredits", "ofCredits", "resetsAt"] },
  claudeDiscount: { type: ["number", "null"], description: "what Claude's list price is divided by while the subscription pays; null without one" },
  paidFrom: { type: "string", enum: ["subscription", "top_up", "none"], description: "what the next call is paid from" },
  limitReached: { type: ["string", "null"], enum: ["week", "period", null], description: "the limit that is full, also while top-ups pay" },
};
export const OneWalletShape: Schema = { ...obj(OneWalletProps), description: `One wallet, in credits (1 credit = $0.01). ${NewTerms}` };
/** What the billing routes add to it (platform wallet-facts.ts walletFields). */
export const WalletFieldsProps: Record<string, Schema> = {
  wallet: { ...OneWalletShape, description: `${OneWalletShape.description} Only for callers with all projects.` },
  topUps: { ...obj({ ends: arr(obj({ kind: { type: "string", enum: ["topup", "gift"] }, credits: num, endsAt: str("ISO time") }), "what ends, soonest first"), neverEndsCredits: num1("credits that never end; below zero: owed") }), description: `The top-up part by end date. Only for callers with all projects. ${NewTerms}` },
  walletState: { ...obj({ paidFrom: OneWalletProps.paidFrom!, limitReached: OneWalletProps.limitReached!, resetsAt: { type: ["string", "null"], description: "when the full limit comes back; null: none is full, or the plan ends instead of renewing" }, weekResetsAt: { type: ["string", "null"], description: "the weekly limit's next reset" }, biggerPlan: { ...bool, description: "a bigger plan is on sale to this organization" } }), description: `Who pays now, for every caller. ${NewTerms}` },
  walletChange: { ...obj({ at: str("ISO time: the renewal"), name: str("the plan it renews as"), credits: num1("credits a period"), week: num1("the most of them in a week"), claudeDiscount: num }), description: "On the older terms only: what the plan becomes at its renewal, and when." },
};

// The foldrun subscription (14 Nov 2026, FOL-173; one for every hosted
// account since 23 Nov 2026): Pro or Max, paid from the wallet for thirty
// days and renewed from it.
const PLAN_NAME = { type: "string", enum: ["starter", "pro", "max", "ultra"] } as Schema;
// Credits are always spendable. Keep the old boolean on every API pin (owner, 16 Dec 2026).
const legacyExtraUsage = { ...bool, deprecated: true, description: "Always true. Wallet spending is automatic up to the monthly limit." };
const CodingPlan = obj(
  {
    plan: PLAN_NAME,
    // null must be in the enum as well as the type (Codex): a plan with no
    // change waiting answers nextPlan: null.
    nextPlan: { type: ["string", "null"], enum: ["starter", "pro", "max", "ultra", null], description: "a change that takes effect at the renewal (a downgrade), or null" } as Schema,
    status: { type: "string", enum: ["active", "ended"] } as Schema,
    periodStart: str("ISO time"),
    periodEnd: str("ISO time; renewed from the wallet then, unless cancelled"),
    priceUsd: num,
    renew: bool,
    terms: { ...obj({ credit: nullable(num), weekCap: nullable(num), monthCap: nullable(num), proMonth: nullable(num) }), description: "the amounts this period was bought with, USD at list price, kept until it renews; absent: the current ones" } as Schema,
    extraUsage: legacyExtraUsage,
    extraUsageCapUsd: { ...nullable(num), description: "the most the wallet may spend in a period, in USD; null: no limit beyond the balance" } as Schema,
  },
  ["plan", "status", "periodStart", "periodEnd", "priceUsd", "renew"],
);
// The plan's one allowance (15 Nov 2026; a month and a week since 21 Nov):
// the coding agent and the account's automations add to the same totals.
const PlanAllowance = obj({
  windows: { type: "array", items: obj({ name: { type: "string", enum: ["month", "week"] } as Schema, usedPct: nullable(num), resetsAt: str("ISO time") }) } as Schema,
  storageGb: { type: "number", description: "GB of stored files the plan includes" } as Schema,
  extraUsage: legacyExtraUsage,
  room: { type: "boolean", description: "whether a new automation would run inside the plan now" } as Schema,
  freeAt: nullable(str("ISO time: when there is room again")),
});
// The one decision every door asks (23 Nov 2026, platform entitlement.ts).
const Entitlement = {
  type: "object",
  description: "kind active (plan, source subscription | wallet, paidThrough, renews), exempt (reason self-hosted | platform | operator), none, or unreadable",
  properties: {
    kind: { type: "string", enum: ["active", "exempt", "none", "unreadable"] },
    plan: str("active: the plan held — starter, pro, max or ultra, or wallet"),
    source: { type: "string", enum: ["subscription", "wallet"] },
    paidThrough: nullable(str("ISO time")),
    renews: bool,
    reason: { type: "string", enum: ["self-hosted", "platform", "operator"] },
  },
  required: ["kind"],
} as Schema;
// Wallet spending and limit this period.
const ExtraUsage = obj(
  { on: legacyExtraUsage, wallet: { ...bool, description: "True for a wallet-only organization, whose period is a UTC calendar month." }, capUsd: nullable(num), spentUsd: { ...nullable(num), description: "spent this period; null to a member or key scoped to some projects" } as Schema, heldUsd: { ...nullable(num), description: "held by calls in flight; null as spentUsd" } as Schema, periodStart: str("ISO time"), periodEnd: str("ISO time") },
  ["on", "capUsd", "spentUsd", "heldUsd", "periodStart", "periodEnd"],
);
const PlanOffer = obj({
  prices: obj({ starter: nullable(num), pro: nullable(num), max: nullable(num), ultra: nullable(num) }),
  available: obj({ starter: bool, pro: bool, max: bool, ultra: bool }),
  credits: { ...obj({ starter: nullable(num), pro: nullable(num), max: nullable(num), ultra: nullable(num) }), description: "older terms: each plan's subscription credit per period, USD at list price; null: not set. On one wallet read `planCredits`" } as Schema,
  weeklyCaps: { ...obj({ starter: nullable(num), pro: nullable(num), max: nullable(num), ultra: nullable(num) }), description: "older terms: the most of it one week allows, USD at list price; null: no weekly cap" } as Schema,
  plan: nullable(CodingPlan),
  balanceUsd: num,
  allowance: nullable(PlanAllowance),
  codeTiers: obj({ fast: obj({ covered: bool }), default: obj({ covered: bool }), max: obj({ covered: bool }) }),
  entitlement: Entitlement,
  extraUsage: nullable(ExtraUsage),
  wallet: { ...obj({ totalUsd: { ...num, description: "the ledger's balance, in USD: top-ups alone. On one wallet what can be spent is `leftCredits`" }, lowCredits: bool, payg: { ...bool, description: "a limit is full and top-ups pay" }, creditsPerUsd: nullable(num), ...OneWalletProps }, ["totalUsd", "payg"]), description: "For callers with all projects. On one wallet it carries the fields of GET /v1/usage `wallet` too." } as Schema,
  walletState: WalletFieldsProps.walletState!,
  walletChange: WalletFieldsProps.walletChange!,
  planCredits: { type: "object", description: "What each plan on sale gives for a 30-day period, by plan. Absent until one wallet is on sale, or where no plan is sold.", additionalProperties: obj({ creditsPerMonth: num1("the credits of a period, for everything"), creditsPerWeek: num1("the most of them one week may use"), claudeDiscount: num1("what Anthropic's list price is divided by while they pay for Claude") }) } as Schema,
});
const CODING_PLANS: Record<string, Shape> = {
  "GET /v1/billing/coding-plan": { response: PlanOffer },
  "POST /v1/billing/coding-plan": {
    body: obj(
      {
        plan: PLAN_NAME,
        resume: { type: "boolean", description: "only the live plan renews again (a stop or a change down taken off); never a purchase — 409 ended: true when there is none" } as Schema,
        period: str("the live plan's periodEnd as shown; 409 changed: true when it is no longer the live plan"),
        maxUsd: { type: "number", description: "the price confirmed; 402 { needUsd, maxUsd } when the plan now costs more; 402 { needUsd, balanceUsd } when the balance is short, with heldUsd, shortUsd (the top-up that makes it fit) and why (work, with freesBy; open; over) when work still running holds too much of it" } as Schema,
      },
      ["plan"],
    ),
    response: obj({ plan: CodingPlan, chargedUsd: num }),
  },
  "PATCH /v1/billing/coding-plan": {
    body: { ...obj({ extraUsage: { ...bool, deprecated: true, description: "Accepted and ignored, including false." }, extraUsageCapUsd: { ...nullable(num), description: "USD a period, 0.01–100000; null: no limit" } as Schema }), anyOf: [{ required: ["extraUsage"] }, { required: ["extraUsageCapUsd"] }] } as Schema,
    response: obj({ plan: nullable(CodingPlan), allowance: nullable(PlanAllowance), extraUsage: nullable(ExtraUsage) }),
  },
  "DELETE /v1/billing/coding-plan": { noBody: "stops the renewal; the plan runs to the end of its period", response: obj({ plan: nullable(CodingPlan) }) },
  "POST /v1/billing/partner/plans": {
    body: obj({ organization: str("a sign-in email or the organization id"), plan: PLAN_NAME, maxUsd: { type: "number", description: "the most this purchase may charge, USD — the price the customer confirmed; 402 { needUsd, balanceUsd } when the balance is short, with heldUsd, shortUsd (the top-up that makes it fit) and why (work, with freesBy; open; over) when work still running holds too much of it" } as Schema, newOnly: { type: "boolean", description: "default true: refuse when the organization already has a live plan" } as Schema }, ["organization", "plan", "maxUsd"]),
    response: obj({ organization: obj({ label: str() }), plan: CodingPlan, chargedUsd: num }),
  },
  "POST /v1/billing/partner/plans/offer": {
    body: obj({ organization: str("a sign-in email or the organization id") }, ["organization"]),
    response: obj({ organization: obj({ label: str() }), prices: obj({ starter: nullable(num), pro: nullable(num), max: nullable(num), ultra: nullable(num) }), available: obj({ starter: bool, pro: bool, max: bool, ultra: bool }), plan: nullable(obj({ plan: PLAN_NAME, status: str(), periodEnd: str() })), shortfallUsd: { ...obj({ starter: nullable(num), pro: nullable(num), max: nullable(num), ultra: nullable(num) }), description: "the credit to sell first, USD: what the price needs, and what work still running holds besides" } as Schema }),
  },
};

const getShelf: Shape = {
  query: [{ name: "path", description: "one file, relative to the kind's folder; omitted, the list" }],
  response: obj({
    kind: str(`the list: ${libraryKind}`),
    entries: arr(obj({
      path: str("relative to the kind's folder"), name: str(), description: str(), owner: nullable(str()), metadata: DocumentMetadata,
      hasScripts: { ...bool, description: "a skill whose folder bundles scripts/" },
      files: arr(str(), "every file of a folder entry, path included; absent for a single file"),
      transport: str("tools: http | script | mcp (a graphql, websocket or grpc tool is http)"),
      runs: str("a script tool: the file it runs"),
      updatedAt: str(),
    }), "with no ?path"),
    path: str("with ?path"),
    content: str("with ?path: UTF-8 text or a base64 skill attachment"),
    encoding: FileEncoding,
    sha256: str("with ?path: SHA-256 of the file bytes for PUT's ifMatch"),
  }),
};

const getShelfHistory: Shape = {
  query: [
    { name: "path", description: "versions that touched this file, relative to the kind's folder; with id, that version narrowed to it" },
    { name: "id", description: "one version in full, with each file's line diff (404 when it touched no file on this shelf)" },
    { name: "limit", description: "without id: 1–500, default 100" },
  ],
  response: obj({
    revisions: arr(obj({ id: str(), at: str(), by: str(), message: str(), commit: nullable(str()), paths: arr(str("relative to the kind's folder")) }), "without id: newest first"),
    id: str("with id: the version"), at: str(), by: str("a signed-in email, api-key, agent:<name>, deploy or system"), message: str(),
    commit: nullable(str()),
    files: arr(obj({
      path: str("relative to the kind's folder"),
      before: nullable(str("null: the file did not exist")),
      after: nullable(str("null: the change deleted it")),
      diff: arr(obj({ kind: str("same | add | del"), text: str() })),
    })),
  }),
};

const postShelf: Shape = {
  body: obj(
    {
      name: str("kebab-case"),
      template: str("start from: a gallery entry, or for tools a transport (http | script | mcp | graphql | websocket | grpc); unknown falls back to blank"),
      language: str("a script tool's language: javascript | python | bash"),
    },
    ["name"],
  ),
  response: obj({ ok: bool, path: str("the first file written, relative to the kind's folder") }),
};

const renameShelf: Shape = { body: obj({ from: str(), to: str(), dryRun: bool, updateReferences: bool }, ["from", "to"]), response: obj({ok: bool, path: str(), changed: arr(str()), moves: arr(obj({from: str(), to: str()}))}) };

const putShelf: Shape = {
  body: obj(
    {
      path: str("relative to the kind's folder"),
      content: str(),
      encoding: FileEncoding,
      message: str("what the version is called in Versions"),
      ifMatch: nullable(str("the sha256 GET answered: a file changed since is refused (409); null: refused when the file exists")),
    },
    ["path", "content"],
  ),
  response: obj({ ok: bool, path: str() }),
};

const deleteShelf: Shape = {
  body: obj({ path: str("a file or folder, relative to the kind's folder") }, ["path"]),
  response: OK,
};

export const SHAPES: Record<string, Shape> = {
  "POST /v1/billing": {
    noBody: "refused with 404 for every caller since FOL-94 (28 Oct 2026): credit comes from a payment (POST /v1/billing/checkout) or the platform organization",
    noResponse: "always the 404 error answer",
  },
  "POST /v1/billing/card": {
    noBody: "starts a Stripe Checkout in setup mode for the organization's own customer; nothing to choose",
    response: obj({ ok: bool, url: str("Stripe's page that collects the card; it returns to /v1/billing/confirm") }, ["ok", "url"]),
  },
  "GET /v1/billing/confirm": {
    query: [{ name: "session_id", description: "the Stripe Checkout session Stripe returns with; everything about it is read from Stripe" }],
    status: "307",
    media: {
      type: "text/plain",
      description:
        "A redirect (307) to the dashboard: /dashboard/wallet?topup=success&usd=…|pending|unknown or ?card=saved|unconfirmed",
    },
  },
  "GET /v1/billing/details": {
    response: obj({
      details: nullable(BillingDetails),
      stripe: { ...bool, description: "card payments are configured on this install" },
      customer: { ...bool, description: "the organization has a Stripe customer" },
      tax: { ...bool, description: "Stripe Tax works GST out from the address" },
    }),
  },
  "PUT /v1/billing/details": {
    body: obj(
      {
        legalName: str("required, at most 200 characters"),
        email: str(),
        abn: str("11 digits passing the ABR check; spaces are dropped"),
        address: { ...obj({ line1: str("required once any of the address is given"), line2: str(), city: str(), state: str(), postcode: str(), country: str("two letters, e.g. AU") }), description: "all empty or absent: no address" },
      },
      ["legalName"],
    ),
    response: obj(
      {
        ok: bool,
        details: BillingDetails,
        synced: { ...bool, description: "Stripe now has them; false without Stripe or when it refused — kept here and sent on the next save or checkout" },
        syncError: str("Stripe's words, when it refused"),
      },
      ["ok", "details", "synced"],
    ),
  },
  "GET /v1/billing/invoices": {
    response: obj({
      stripe: { ...bool, description: "Stripe is configured and the organization has a customer there — false means no invoices to list" },
      invoices: arr(
        obj({
          id: str(),
          number: { type: ["string", "null"], description: "Stripe's invoice number; null on a draft" },
          description: str("what it was for: its first line, or First month / Plan change / Monthly fee"),
          createdAt: { type: ["string", "null"], description: "ISO time it was raised" },
          amount: { ...num, description: "the total in the invoice's currency, major units" },
          currency: { type: ["string", "null"] },
          status: { type: ["string", "null"], description: "paid | open | void | uncollectible | draft" },
          url: { type: ["string", "null"], description: "Stripe's hosted page for the invoice" },
          pdfUrl: { type: ["string", "null"] },
        }),
        "the plan's tax invoices from Stripe, newest first, at most 24",
      ),
      receipts: arr(
        obj({
          t: str(), usd: num, label: str("the ledger line's description"),
          receiptUrl: { type: ["string", "null"], description: "Stripe's hosted receipt; null for a credit not paid by card" },
        }),
        "every credit purchase (a topup line on the ledger), newest first",
      ),
    }),
  },
  "GET /v1/billing/statement": {
    query: [
      { name: "month", description: "YYYY-MM; default this month" },
      { name: "format", description: "csv answers text/csv (an attachment: date, kind, description, workspace, flow, run, amount_usd, models_usd, platform_usd, reference, reason); otherwise JSON" },
    ],
    response: obj({
      month: str(),
      spentUsd: { ...num, description: "usage and fees" },
      addedUsd: num,
      removedUsd: { ...num, description: "expiries, refunds, chargebacks — taken off but not spent" },
      rows: arr(ledgerLine({ label: str("the line's description") })),
    }),
  },
  "POST /v1/billing/stripe": {
    body: {
      ...obj({ id: str(), type: str(), created: int, data: obj({ object: { type: "object", additionalProperties: true } }) }),
      additionalProperties: true,
      description: "a Stripe event, signed in the Stripe-Signature header over the raw body",
    },
    response: obj({ ok: bool, status: str("ok | skipped | ignored"), outcome: str() }),
  },
  "GET /v1/billing/wallet": {
    response: obj({
      enabled: { ...bool, description: "billing is on" },
      creditsPerUsd: { ...nullable(num), description: "what a dollar here is in the credits every page shows (100: 1 credit = $0.01); null: dollars are shown" } as Schema,
      stripe: { ...bool, description: "card payments are configured on this install" },
      summary: obj({
        balanceUsd: num,
        spendableUsd: { ...num, description: "with a subscription sold in credits: the balance and what the subscription can pay now; absent otherwise" },
        welcomeCredits: arr(obj({ leftUsd: num, expiresAt: { type: "string", format: "date-time" } }), "Unspent gifts in the balance, earliest expiry first. Only for callers with all projects."),
        burnPerDayUsd: { ...num, description: "average spend per day over the days with data, up to 30" },
        spend7dUsd: num, spend30dUsd: num,
        daysLeft: { type: ["number", "null"], description: "until empty at this burn; null without burn or when a grant would expire before it is spent" },
        emptyOn: { type: ["string", "null"], description: "ISO date the balance hits zero at this burn" },
        warnBelowUsd: num,
        daily: arr(obj({ day: str(), usd: num }), "the last thirty days, oldest first"),
        monthToDateUsd: num,
        suggestedTopUpUsd: { type: ["number", "null"], description: "about a month at this burn; null when nothing is burning" },
        overdraft: { ...obj({ limitUsd: { type: ["number", "null"] } }), type: ["object", "null"] },
        waived: Waived,
      }),
      ...WalletFieldsProps,
      cardSaved: bool,
      autoTopUp: nullable(AutoTopUp),
      email: { type: ["string", "null"], description: "where low-balance warnings go" },
      tomanTopUp: { ...obj({ url: str("foldrun.ir's charge page with this organization filled in") }), type: ["object", "null"], description: "paying in Toman at foldrun.ir; null where it cannot sell now" },
      topUp: obj({
        minUsd: { ...num, description: "the least card top-up or auto top-up refill (a console setting; $5 by default)" },
        maxUsd: { type: ["number", "null"], description: "the most one card top-up may be; null: any amount (up to what Stripe takes in one payment)" },
        amounts: arr(num, "the quick amounts the billing page offers, in dollars"),
      }),
    }),
  },
  ...PARTNER_TOPUPS,
  ...CODING_PLANS,
  "PUT /v1/billing/wallet": {
    body: obj({
      autoTopUp: { ...AutoTopUp, type: ["object", "null"], description: "null turns auto top-up off; omitted, unchanged" },
      email: { type: ["string", "null"], description: "where low-balance warnings go; null or empty clears it; omitted, unchanged" },
    }),
    response: OK,
  },
  "GET /v1/identity": {
    query: [{ name: "project", description: "fill the project into the subject" }],
    response: obj({
      enabled: { ...bool, description: "keyless identities are on (FOLDRUN_OIDC_ISSUER is set)" },
      issuer: { type: ["string", "null"] },
      subject: str("account:<organization>:workspace:<project>:agent:<agent> — pin at least the organization"),
      tokenSeconds: int,
    }),
  },
  "PATCH /v1/keys/{id}": {
    body: obj(
      {
        models: {
          type: ["object", "null"],
          description: "a gateway key's model map: { opus?, sonnet?, haiku? }, each provider/model (e.g. openai/gpt-6); null clears it",
          properties: { opus: str(), sonnet: str(), haiku: str() },
        },
        requireCustomer: { ...bool, description: "FOL-168: every run (an API key) or gateway call (a gateway key) with it must name an end customer; not for an A2A key" },
        walletUsd: { type: "number", description: "an organization key (credential: organization): the most bought credits may pay for its calls, USD, 0 (the plan only) to 100000; sent on its own" },
        mediaToText: { ...bool, description: "FOL-268: images and PDFs in this key's model calls are read into text by foldrun before the call (no image or document tokens); off by default; sent on its own" },
      },
      [],
    ),
    response: obj({ ok: bool, id: str(), models: { type: ["object", "null"], properties: { opus: str(), sonnet: str(), haiku: str() } }, requireCustomer: bool, walletUsd: { type: "number" }, mediaToText: bool }, ["ok", "id"]),
  },
  "DELETE /v1/keys/{id}": {
    response: obj({ ok: bool, id: str(), revoked: { ...bool, description: "whether this call ended a live key (false: it was already revoked or expired)" } }, ["ok", "id", "revoked"]),
  },
  "POST /v1/keys/{id}/rotate": {
    body: obj({
      grace: { type: ["string", "integer"], description: "how long the old key keeps working: 0 (default) or a duration up to 7d — 30m, 1h, 24h. A cli-login key rotating itself ignores it (10 minutes)" },
    }),
    response: obj(
      {
        ok: bool,
        key: nullable(str("the new key, shown once; null on an Idempotency-Key replay: it is never kept for one")),
        id: str(), prefix: str(), role: str(),
        workspaces: { type: ["array", "null"], items: str() },
        expiresAt: { type: ["string", "null"] },
        replaced: obj({ id: str("the key this one replaces"), endsAt: str("when the old key stops working") }),
      },
      ["ok", "key", "id"],
    ),
  },
  "GET /v1/organization/knowledge": getShelf,
  "GET /v1/organization/tools": getShelf,
  "GET /v1/organization/hooks": getShelf,
  "GET /v1/organization/memory": getShelf,
  "GET /v1/organization/skills": getShelf,
  "GET /v1/organization/knowledge/history": getShelfHistory,
  "GET /v1/organization/tools/history": getShelfHistory,
  "GET /v1/organization/hooks/history": getShelfHistory,
  "GET /v1/organization/memory/history": getShelfHistory,
  "GET /v1/organization/skills/history": getShelfHistory,
  "POST /v1/organization/knowledge": postShelf,
  "POST /v1/organization/tools": postShelf,
  "POST /v1/organization/hooks": postShelf,
  "POST /v1/organization/memory": postShelf,
  "POST /v1/organization/skills": postShelf,
  "POST /v1/organization/skills/import": {
    noBody: "the body is one skill as a .skill or .zip (SKILL.md at its top or in its one top folder), sent as application/zip with a Content-Length, at most 10 MB; not JSON",
    bodyMedia: SkillArchiveBody,
    query: SkillImportQuery.filter((q) => q.name !== "kind"),
    response: skillImportAnswer(false),
  },
  "PUT /v1/organization/knowledge": putShelf,
  "PUT /v1/organization/tools": putShelf,
  "PUT /v1/organization/hooks": putShelf,
  "PUT /v1/organization/memory": putShelf,
  "PUT /v1/organization/skills": putShelf,
  "DELETE /v1/organization/knowledge": deleteShelf,
  "PATCH /v1/organization/tools": renameShelf,
  "PATCH /v1/organization/skills": renameShelf,
  "PATCH /v1/organization/hooks": renameShelf,
  "PATCH /v1/organization/knowledge": renameShelf,
  "PATCH /v1/organization/memory": renameShelf,
  "DELETE /v1/organization/tools": deleteShelf,
  "DELETE /v1/organization/hooks": deleteShelf,
  "DELETE /v1/organization/memory": deleteShelf,
  "DELETE /v1/organization/skills": deleteShelf,
  "GET /v1/organization/gallery": {
    response: obj({
      tools: arr(obj({
        name: str(),
        kind: str("tools | skills — the library shelf it installs onto"),
        title: str(), description: str(), metadata: DocumentMetadata,
        files: arr(obj({ kind: str("tools | skills"), file: str(), content: str(), encoding: FileEncoding }), "definition and program (a skill: SKILL.md and its references), whole"),
        installed: { type: ["string", "null"], description: "current | differs — this organization's copy; null when not installed" },
      })),
    }),
  },
  "POST /v1/organization/gallery": {
    body: obj({ tool: str("a gallery tool's or skill's name") }, ["tool"]),
    response: obj({ ok: bool, path: str() }),
  },
  "GET /v1/oauth/callback": {
    query: [
      { name: "code", description: "from the provider" },
      { name: "state", description: "the single-use nonce the start made" },
      { name: "iss", description: "the provider's issuer (RFC 9207), checked when sent" },
      { name: "error", description: "the provider refused" },
      { name: "error_description", description: "shown only to the browser that started the consent" },
    ],
    status: "307",
    media: {
      type: "text/plain",
      description: "A redirect (307) to /dashboard/settings with ?connected=<secret>[&connected_static=1], or ?connect_error=<why>",
    },
  },
  "GET /v1/oauth/clients": {
    response: obj({
      clients: arr(obj({
        name: str(), authorize_url: str(), token_url: str(), client_id: str(), scopes: str(),
        authorize_extra: { type: "object", additionalProperties: { type: "string" } },
        pkce: bool, issuer: str(), token_auth: str("client_secret_post | client_secret_basic | none; absent is the form body"),
        iss_parameter: bool, revocation_url: str(), device_url: str(), par_url: str(),
        client_assertion_kid: str(), client_assertion_alg: str(), dpop: bool, tls_client_cert: str(),
        public_jwk: { type: "object", additionalProperties: true, description: "private_key_jwt: the public key the provider registers (the private key never comes back)" },
        createdAt: str(),
      }), "metadata only — the client_secret never comes back"),
    }),
  },
  "POST /v1/oauth/clients": {
    body: {
      ...obj({
        name: str("kebab-case, e.g. google-ads; with mcp, optional (default mcp-<host>)"),
        config: OAuthClientConfig,
        mcp: str("an MCP server's https URL: the app is discovered (RFC 9728), registered (client ID metadata document or RFC 7591) and saved with the server as its resource (RFC 8707)"),
        client_id: str("with mcp: a public client registered by hand, for a server that lets no app register itself (no client_secret: a confidential app is saved with { name, config })"),
        scopes: str("with mcp: instead of the scopes the server names"),
      }),
      oneOf: [{ required: ["name", "config"] }, { required: ["mcp"] }],
    } as Schema,
    response: obj({
      ok: bool, name: str(), public_jwk: { type: "object", additionalProperties: true, description: "private_key_jwt: the public key to register with the provider" },
      resource: str("with mcp: the resource tokens are asked for"), issuer: str("with mcp"), scopes: str("with mcp"),
      registration: str("with mcp: metadata-document | dynamic | manual"), resource_name: str("with mcp: the server's own name, when it gives one"),
    }),
  },
  "GET /v1/oauth/client-metadata": {
    response: obj({
      client_id: str("this document's own URL"), client_name: str(), client_uri: str(), redirect_uris: arr(str(), "this install's OAuth callback only"),
      grant_types: arr(str()), response_types: arr(str()), token_endpoint_auth_method: str("none"),
    }),
  },
  "DELETE /v1/oauth/clients": {
    body: obj({ client: str("a saved client's name") }, ["client"]),
    response: OK,
  },
  "GET /v1/oauth/connections": {
    response: obj({
      connections: arr(obj({
        name: str("the secret"),
        workspace: str("absent for the organization's own"),
        client: { type: ["string", "null"], description: "the saved client a reconnect runs" },
        scopes: str(), connectedAt: str(), refreshExpiresAt: str(),
        lastError: str(), lastErrorAt: str(), notifiedAt: str(), lastOkAt: str(),
        linkOnly: bool,
        status: str("ok | expiring | expired | failed | no-client"),
        daysLeft: { type: ["integer", "null"] },
        reconnectUrl: str("the settings page opened on this secret"),
      })),
    }),
  },
  "POST /v1/oauth/handoff/{id}": {
    noBody: "the hand-off in the path names the client, secret, project and scopes; a signed-in person accepts it",
    response: obj({ ok: bool, url: str("the provider's authorize URL, bound to this browser") }, ["ok", "url"]),
  },
  "POST /v1/oauth/reconnect": {
    body: obj(
      {
        secret: str("the oauth2 secret to connect again"),
        project: str("its project; omitted, the organization's"),
        provider: str("a saved client's name (or its prefix) for a secret that has none of its own"),
        scopes: str("space-separated, at most 2000 characters; omitted, the scopes it was connected with, else the client's default"),
      },
      ["secret"],
    ),
    response: {
      ...ConsentStart,
      properties: {
        ...(ConsentStart.properties as Record<string, Schema>),
        client: str("the saved client it runs"),
        redirectUri: str("the callback the consent returns to"),
        scopes: str("the scopes asked for, when known"),
      },
    },
  },
  "POST /v1/oauth/device": {
    body: obj({
      client: str("a saved OAuth app with a device_url"),
      secret: str("the secret the grant becomes, UPPER_SNAKE_CASE"),
      project: str("omitted, the organization's"),
      scopes: str("space-separated, instead of the app's default"),
    }, ["client", "secret"]),
    response: obj({
      id: str("poll POST /v1/oauth/device/<id>"),
      user_code: str("what the person types"),
      verification_uri: str("where they type it"),
      verification_uri_complete: str("the same page with the code in it, when the provider gives one"),
      expires_in: { ...int, description: "seconds, at most 600" },
      interval: { ...int, description: "seconds between polls; add 5 on slow_down" },
    }, ["id", "user_code", "verification_uri", "expires_in", "interval"]),
  },
  "POST /v1/oauth/device/{id}": {
    noBody: "a poll needs nothing but the id in the path: one token request to the provider",
    response: obj({
      status: str("pending | slow_down | connected | denied | expired"),
      name: str("connected: the secret"), workspace: str(), stored: str("connected: oauth2 | static"),
      reason: str("denied or expired: why"),
    }, ["status"]),
  },
  "POST /v1/oauth/discover": {
    body: obj({
      issuer: str("the provider's issuer URL (https, no query or fragment)"),
      has_secret: { ...bool, description: "the app has a client secret (default true): picks token_auth" },
      pkce: { ...bool, description: "false: do not refuse a server that lists PKCE methods without S256" },
      token_auth: str("a token_auth already chosen, kept over the server's list"),
    }, ["issuer"]),
    response: obj({
      config: obj({
        issuer: str(), authorize_url: str(), token_url: str(), revocation_url: str(), device_url: str(), par_url: str(),
        par_required: bool, iss_parameter: bool, token_auth: str("absent: the form body"), metadata_url: str("where the metadata was read"),
        metadata: { type: "object", additionalProperties: true, description: "the server's metadata document as read" },
      }, ["issuer", "token_url", "iss_parameter", "metadata_url"]),
    }),
  },
  "POST /v1/oauth/start": {
    body: obj(
      {
        client: str("a saved OAuth client's name"),
        secret: str("the secret the result becomes"),
        project: str("omitted, the organization's"),
        scopes: str("space-separated, instead of the client's default; at most 2000 characters"),
      },
      ["client", "secret"],
    ),
    response: ConsentStart,
  },
};
