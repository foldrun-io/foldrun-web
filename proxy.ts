// The dashboard's front door. Pages render whatever tenant the URL names,
// which was fine when the only URLs came from `next dev` — and is an open
// door the day the dashboard faces the internet. This proxy makes the
// session cookie the authority: whatever `?tenant=` a request carries is
// overwritten with the signed-in user's own account before any page sees
// it, so the page code — which still reads searchParams — cannot be lied
// to, and did not have to change.
//
// API routes authenticate per-request in resolveTenant (Bearer key, or the
// same session cookie); the one thing they get here is the cross-site
// check, because it has to sit in front of every write route at once.

import { NextRequest, NextResponse } from "next/server";
import { verifySession, SESSION_COOKIE, hasUsers } from "@/server/users";
import { crossSiteWrite, jsonOnly } from "@/server/csrf";
import { bodyTooLarge, DEPLOY_BODY_LIMIT_BYTES } from "@/server/body-limit";
import { apiGate, a2aGate, errorShapeOf } from "@/server/api-limits";
import { A2A_BODY_BYTES, A2aError, RPC, rpcErrorBody } from "@/server/a2a-protocol";
import { BOTH_NAMES_HEADER, ERROR_SHAPE_HEADER, RESOLVED_VERSION_HEADER } from "@/server/api-version";
import { errorBody } from "@/server/error-shape";
import { partnerSelectsVersion } from "@/server/organization-names";
import { versionHeaders } from "@/server/release";
import { storeOrigin } from "@/lib/storage";
import { unsafeApiPath } from "@/server/raw-path";
import { legacyAlias } from "@/server/legacy-routes";
import { foreignRequestPath, projectQueryRefusal } from "@/server/project-request-names";
import { LOCALE_COOKIE, brandForHost, localeForHost, offersPersian } from "@/server/locale-host";

/** X-Foldrun-Version (and X-Foldrun-Api, X-Foldrun-Cli) on a response, so any
 *  client — the CLI's update notice, a script, a support ticket's curl -i —
 *  can see what it is talking to without a second request. */
function stamped(res: NextResponse): NextResponse {
  for (const [k, v] of Object.entries(versionHeaders())) res.headers.set(k, v);
  return res;
}

/**
 * Routes that serve bytes behind their own locked `Content-Security-Policy`
 * (`default-src 'none'; sandbox`) and `nosniff`: the storage download, the
 * run archive and the browser theater, avatars, and the token-gated approve
 * page. Their headers are deliberate — the blanket policy below would only
 * add noise, and `X-Frame-Options: DENY` could break an embedded preview —
 * so they are left exactly as they are — and so are `/s/<token>` share
 * links, which the proxy has seen since its matcher took every path (27 Oct
 * 2026) and which set their own headers.
 */
function selfHardened(pathname: string): boolean {
  if (pathname.startsWith("/v1/avatars/") || pathname.startsWith("/v1/approve/") || pathname.startsWith("/s/")) return true;
  const m = pathname.match(/^\/v1\/projects\/[^/]+\/(.+)$/);
  if (!m) return false;
  return m[1] === "storage/download" || /^runs\/[^/]+\/(archive|live)$/.test(m[1]);
}

/** Served over TLS — directly, or behind the tunnel/nginx edge that sets
 *  x-forwarded-proto (server/users.ts reads the same signal). HSTS is only
 *  meaningful then; a browser ignores it over http anyway. */
function overHttps(req: NextRequest): boolean {
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return proto === "https" || req.nextUrl.protocol === "https:";
}

/**
 * The dashboard's baseline response hardening, on every page and every API
 * response the proxy returns — except the self-hardened byte routes above.
 *
 * X-Frame-Options and the CSP's frame-ancestors are the clickjacking fence;
 * nosniff, Referrer-Policy and Permissions-Policy are the usual floor; HSTS
 * only over TLS. The CSP is **enforced** (28 Oct 2026): a per-request nonce
 * goes into the policy, and the same policy rides on the request (forward()
 * below), which is where Next reads the nonce to tag its own scripts — every
 * page is rendered per request for that reason, the docs and help included.
 * FOLDRUN_CSP=report-only is the way back: the policy is then only reported.
 */
function harden(res: NextResponse, req: NextRequest, nonce: string): NextResponse {
  if (selfHardened(req.nextUrl.pathname)) return res;
  const h = res.headers;
  h.set("X-Frame-Options", "DENY");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  // No other site's window may hold a reference to ours, and our responses
  // are not loaded by other sites (27 Oct 2026, ZAP 90004).
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  // The marks in our mail are the exception: a webmail page shows them.
  const mailMark = /^\/mail\/[a-z]+\.png$/.test(req.nextUrl.pathname);
  h.set("Cross-Origin-Resource-Policy", mailMark ? "cross-origin" : "same-site");
  // This host only: includeSubDomains would bind every name under it to
  // HTTPS for a year, which a dashboard header has no business deciding.
  if (overHttps(req)) h.set("Strict-Transport-Security", "max-age=31536000");
  // A webhook URL answers machines and never renders a page: its reply is
  // the delivery hook's data (core door.ts), so it gets the hook policy —
  // nothing loads, the document is sandboxed — not the page one.
  const policy = /^\/v1\/inbound\//.test(req.nextUrl.pathname) ? HOOK_CSP : csp(nonce);
  h.set(process.env.FOLDRUN_CSP === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy", policy);
  return res;
}

/** core door.ts DOOR_FIXED_HEADERS' policy, for every /v1/inbound/ reply. */
export const HOOK_CSP = "default-src 'none'; sandbox";

/** The page policy. Scripts only with this request's nonce, and what those
 *  load ('strict-dynamic'); `next dev` also needs eval, production never. */
function csp(nonce: string): string {
  // The object store's origin (core storeOrigin: the same host the presigned
  // URLs are built on, path-style or virtual-hosted; none unless S3 is the
  // driver in force). The browser PUTs an upload straight to it, and a video,
  // audio or PDF preview is a redirect to a signed link there.
  const store = storeOrigin() ?? "";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // The store's origin is named for what reaches it directly: uploads
    // (connect), video and audio (media), a PDF in a frame. Images are served
    // from here (?inline=1), so img-src stays as it is.
    ["connect-src 'self'", store].filter(Boolean).join(" "),
    ["media-src 'self'", store].filter(Boolean).join(" "),
    ["frame-src 'self'", store].filter(Boolean).join(" "),
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

/** The request as the app sees it: the nonce, and the policy Next reads it
 *  from (it takes the nonce out of the request's CSP header). */
function forward(req: NextRequest, nonce: string, from: Headers = req.headers): Headers {
  const h = new Headers(from);
  h.set("x-nonce", nonce);
  h.set("content-security-policy", csp(nonce));
  // Always written here, so a caller's own header never decides it.
  h.set("x-foldrun-locale", localeFor(req));
  // Whether this host lets a person choose a language (a Persian host): the
  // switch is drawn from this, so an English site never shows one.
  if (offersPersian(req.headers.get("host"))) h.set("x-foldrun-locale-choice", "1");
  else h.delete("x-foldrun-locale-choice");
  return h;
}

/** The language of a page request (server/locale-host.ts). The host is the
 *  request's own Host header until the second address brings the one trusted
 *  resolver (foldrun-infra docs/persian-ir-plan.md, decision 5). */
function localeFor(req: NextRequest): "en" | "fa" {
  return localeForHost(req.headers.get("host"), req.cookies.get(LOCALE_COOKIE)?.value);
}

/** An unpredictable per-request token for the CSP nonce. randomUUID is in
 *  both the node and edge runtimes a middleware may run in. */
function makeNonce(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/**
 * /a2a/… — outside agents (A2A, 1 Nov 2026). The same floor as /v1: the
 * raw-path guard, a body limit, the cross-site rule and the rate gate,
 * before any route runs. Not /v1's Foldrun-Version (A2A has its own
 * A2A-Version, which the route answers) and never a session: the cookie is
 * taken off the request, so nothing behind it can authenticate with one —
 * an /a2a route takes an A2A key, Bearer, and nothing else. Refusals are
 * JSON-RPC error objects, which an A2A client reads.
 */
async function a2aIngress(req: NextRequest): Promise<NextResponse> {
  const refuse = (status: number, code: number, message: string, headers: Record<string, string> = {}) =>
    NextResponse.json(rpcErrorBody(null, new A2aError(code, message, code === RPC.SERVER_ERROR ? { reason: status === 429 ? "RATE_LIMITED" : "PERMISSION_DENIED" } : {})), { status, headers });
  const keyed = apiKeyAsBearer(req);
  if (typeof keyed === "string") return refuse(400, RPC.INVALID_REQUEST, keyed);
  req = keyed;
  const badPath = unsafeApiPath(new URL(req.url).pathname);
  if (badPath) return refuse(400, RPC.INVALID_REQUEST, `Request payload validation error: ${badPath}`);
  const why = crossSiteWrite(req);
  if (why) return refuse(403, RPC.SERVER_ERROR, why);
  const declared = Number(req.headers.get("content-length"));
  if (bodyTooLarge(req.headers.get("content-length")) || (Number.isFinite(declared) && declared > A2A_BODY_BYTES)) {
    return refuse(413, RPC.INVALID_REQUEST, `Request payload validation error: an A2A request is at most ${A2A_BODY_BYTES} bytes`);
  }
  const gate = await a2aGate(req);
  if (gate.limited) return refuse(429, RPC.SERVER_ERROR, gate.limited.message, gate.headers);
  const forwarded = new Headers(req.headers);
  forwarded.delete("cookie");
  forwarded.delete(RESOLVED_VERSION_HEADER);
  forwarded.delete(BOTH_NAMES_HEADER);
  const res = NextResponse.next({ request: { headers: forwarded } });
  for (const [k, v] of Object.entries(gate.headers)) res.headers.set(k, v);
  return res;
}

/** Does the request carry an OAuth access token (server/mcp-oauth.ts)? */
function appBearer(req: NextRequest): boolean {
  const authz = req.headers.get("authorization");
  if (!authz || !/^bearer\s/i.test(authz)) return false;
  const t = authz.replace(/^bearer\s+/i, "").trim();
  return t.startsWith("fmcp_at_") || t.startsWith("fapp_at_");
}

/**
 * One API, one key, sent either way (owner, 22 Nov 2026: "one api works
 * with both platform and the llm proxy like how anthropic does itself"):
 * `x-api-key: <key>` as Anthropic's API takes it, or `Authorization: Bearer
 * <key>`. An x-api-key becomes the Bearer here, before anything reads the
 * request, so every check behind it (auth, the rate gate, the cross-site
 * rule, which passes a Bearer) sees one. Both, and different: refused.
 */
function apiKeyAsBearer(req: NextRequest): NextRequest | string {
  const x = req.headers.get("x-api-key")?.trim();
  if (!x) return req;
  const authz = req.headers.get("authorization");
  if (authz && !(/^bearer\s+/i.test(authz) && authz.replace(/^bearer\s+/i, "").trim() === x)) return "send the key once — x-api-key or Authorization: Bearer, not two different ones";
  // One credential header goes on, the Bearer — never both (Codex review).
  const headers = new Headers(req.headers);
  headers.delete("x-api-key");
  headers.set("authorization", `Bearer ${x}`);
  return new NextRequest(req, { headers });
}

/** A refusal the proxy makes itself, before the gate: in the body the gate
 *  would choose — the version asked, else the account's pin, else current;
 *  the old body for a browser (api-limits.ts errorShapeOf). */
async function proxyRefusal(req: NextRequest, message: string, status: number): Promise<NextResponse> {
  // The key as the gate will read it, x-api-key included (Codex review).
  const keyed = apiKeyAsBearer(req);
  return NextResponse.json(errorBody(message, status, {}, await errorShapeOf(typeof keyed === "string" ? req : keyed)), { status });
}

export async function proxy(incoming: NextRequest) {
  let req = incoming;
  if (["git.foldrun.io", "git.foldrun.dev", "git.cloudagent.ir"].includes((req.headers.get("host") ?? req.nextUrl.hostname).split(":")[0].toLowerCase())) {
    return new NextResponse(null, { status: 404 });
  }
  const nonce = makeNonce();
  if (/^\/a2a(\/|$)|^\/v1\/inbound\/a2a_/.test(req.nextUrl.pathname)) {
    return harden(stamped(await a2aIngress(req)), req, nonce);
  }
  // The API: /v1/… and /v1 itself (which no route takes: its JSON 404).
  const api = /^\/v1(\/|$)/.test(req.nextUrl.pathname);
  if (!api && !/^\/dashboard(\/|$)/.test(req.nextUrl.pathname)) {
    // Every other page (sign-in, signup, reset, the home page): no session
    // logic, but the same security headers as the dashboard. Until 27 Oct
    // 2026 they got none — the quality stack's ZAP scan found a frameable
    // sign-in page with no CSP, nosniff or Permissions-Policy.
    // CloudAgent's tab icon: Next lets app/icon.svg win over any icon a
    // page names, so the brand's own is swapped in here, by host.
    if (req.nextUrl.pathname === "/icon.svg" && brandForHost(req.headers.get("host")) === "cloudagent") {
      return harden(NextResponse.rewrite(new URL("/brand/cloudagent/icon.svg", req.url)), req, nonce);
    }
    return harden(NextResponse.next({ request: { headers: forward(req, nonce) } }), req, nonce);
  }
  if (api) {
    // An encoded / \ or NUL, or a . / .. segment, in the raw path: no route
    // takes one, and a decoded %2F turns a name into a path (30 Oct 2026,
    // server/raw-path.ts). Refused before anything else reads the request.
    const badPath = unsafeApiPath(new URL(req.url).pathname);
    if (badPath) return harden(stamped(await proxyRefusal(req, badPath, 400)), req, nonce);
    const keyed = apiKeyAsBearer(req);
    if (typeof keyed === "string") return harden(stamped(await proxyRefusal(req, keyed, 400)), req, nonce);
    req = keyed;
    // An R1 route that moved: answered by the route that took its place, for
    // 30 days (server/legacy-routes.ts). Everything below reads the new path.
    const alias = legacyAlias(req.method, req.nextUrl.pathname);
    if (alias) req.nextUrl.pathname = alias.to;
    // `?project=` and the older `?workspace=` together: a 400 before any
    // route runs (routes read either, server/project-request-names.ts).
    const bothNames = req.nextUrl.pathname.startsWith("/v1/") && !foreignRequestPath(req.nextUrl.pathname)
      ? projectQueryRefusal(req.nextUrl.searchParams) : null;
    if (bothNames) return harden(stamped(await proxyRefusal(req, bothNames, 400)), req, nonce);
    // A cookie-carrying write from an origin that is not ours — or a write
    // to a sign-in route, cookie or not. SameSite=Lax is the first layer;
    // this is the second, and it refuses before any handler runs. Bearer
    // requests and non-browser requests (no Origin, no Sec-Fetch-Site) pass.
    const why = crossSiteWrite(req);
    if (why) return harden(stamped(await proxyRefusal(req, why, 403)), req, nonce);
    // Those sign-in routes take JSON only, which no HTML form can send.
    const notJson = jsonOnly(req);
    if (notJson) return harden(stamped(await proxyRefusal(req, notJson, 415)), req, nonce);
    // Over the limit Next would hand the route a truncated body, silently
    // (server/body-limit.ts). Refuse it whole instead.
    const deploy = req.method === "POST" && /^\/v1\/projects\/[^/]+\/deploy\/?$/.test(req.nextUrl.pathname);
    const tooBig = bodyTooLarge(req.headers.get("content-length"), deploy ? DEPLOY_BODY_LIMIT_BYTES : undefined);
    if (tooBig) return harden(stamped(await proxyRefusal(req, tooBig, 413)), req, nonce);
    // API version, rate limit, deprecation — server/api-limits.ts.
    const gate = await apiGate(req, alias);
    const forwarded = new Headers(req.headers);
    forwarded.delete(RESOLVED_VERSION_HEADER);
    forwarded.delete(ERROR_SHAPE_HEADER);
    forwarded.delete(BOTH_NAMES_HEADER);
    // An OAuth app's token (an AI app's /v1/mcp one, or FOL-682's for the
    // REST API) is the app's whole credential: the session cookie that rides
    // beside it in a browser is taken off, so no route behind — those that
    // read the cookie alone included — can act as the person instead.
    if (appBearer(req)) forwarded.delete("cookie");
    for (const [k, v] of Object.entries(gate.requestHeaders)) forwarded.set(k, v);
    const res = gate.refuse ?? (alias
      ? NextResponse.rewrite(req.nextUrl, { request: { headers: forwarded } })
      : NextResponse.next({ request: { headers: forwarded } }));
    const routeSelectsVersion = !gate.refuse && partnerSelectsVersion(req, req.nextUrl.pathname);
    for (const [k, v] of Object.entries(gate.headers)) {
      // Next keeps a proxy response header ahead of the route's header.
      if (k !== "foldrun-version" || !routeSelectsVersion) res.headers.set(k, v);
    }
    return harden(stamped(res), req, nonce);
  }

  // Local development trusts the URL, exactly as the API's dev fallback
  // trusts the x-foldrun-organization header. Only `next dev` sets this.
  if (process.env.FOLDRUN_DEV_NO_AUTH === "1") return harden(NextResponse.next({ request: { headers: forward(req, nonce) } }), req, nonce);

  const user = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) {
    // An install with no users yet goes to signup, not a login it can't pass.
    const to = req.nextUrl.clone();
    to.pathname = (await hasUsers()) ? "/login" : "/signup";
    to.search = `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`;
    return harden(NextResponse.redirect(to), req, nonce);
  }

  const requestHeaders = forward(req, nonce);
  const url = req.nextUrl.clone();
  url.searchParams.set("tenant", user.tenant);
  return harden(NextResponse.rewrite(url, { request: { headers: requestHeaders } }), req, nonce);
}

export const config = {
  // Every page and route (27 Oct 2026): every response gets the security
  // headers. Static assets stay out (next.config.ts sets theirs).
  // Smart HTTP reads its stream directly. Proxy buffers and truncates large bodies.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|(?:v1/git/)?[a-zA-Z0-9_-]+\\.git/(?:info/refs|git-upload-pack|git-receive-pack)/?$).*)"],
};
