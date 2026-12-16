// Signing an app in, step one (server/oauth-sign-in.ts): OAuth 2.1's authorization request, as Claude
// Code's login sends it.
//
//   GET ?response_type=code&client_id=foldrun-cli&redirect_uri=…&code_challenge=…&code_challenge_method=S256
//       &state=…[&scope=…][&hostname=…]
//
// Open on purpose: there is no credential yet. It starts a sign-in row and sends the browser to the brand's
// dashboard page that asks the person, carrying what was asked sealed. A redirect that is not the person's
// own computer or the dashboard's paste page is answered here and never followed (RFC 6749 §4.1.2.1).

import { NextRequest, NextResponse } from "next/server";
import { beginCliLogin, requestOrigin, signInSecret, APPROVE_WINDOW_MS, SignInsFull } from "@/server/cli-login";
import { publicOrigin } from "@/server/auth-flows";
import { errorResponse } from "@/server/api";
import { limitSignInStart } from "@/server/sign-in-limit";
import { CLI_CLIENT_ID, allowedRedirect, validChallenge, oauthError, sealAuthorize, redirectAfter } from "@/server/oauth-sign-in";

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    const dashboard = publicOrigin(req);
    // RFC 6749 §3.1: a parameter given twice is an error.
    for (const k of ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state"]) {
      if (q.getAll(k).length > 1) return oauthError("invalid_request", `${k} is given more than once`);
    }
    if (q.get("client_id") !== CLI_CLIENT_ID) return oauthError("invalid_client", `unknown client_id — this sign-in serves the CLI only`);
    const redirectUri = allowedRedirect(q.get("redirect_uri"), dashboard);
    if (!redirectUri) return oauthError("invalid_request", "redirect_uri must be http://localhost:<port>/callback (or 127.0.0.1, [::1]) or this dashboard's /cli/callback");
    const state = q.get("state") ?? "";
    const back = (error: string, description: string) =>
      NextResponse.redirect(redirectAfter({ code: "", id: "", clientId: CLI_CLIENT_ID, redirectUri, challenge: "", state, until: 0 }, { error, description }), 302);
    if (q.get("response_type") !== "code") return back("unsupported_response_type", "response_type must be code");
    if (!state || state.length > 512) return back("invalid_request", "state is required (at most 512 characters)");
    if (q.get("code_challenge_method") !== "S256" || !validChallenge(q.get("code_challenge"))) {
      return back("invalid_request", "PKCE is required: code_challenge (S256, 43 characters) with code_challenge_method=S256");
    }
    // Refused for too many starts: said back to the app, which is waiting at its redirect (Codex), not to the browser.
    if (await limitSignInStart(req)) return back("temporarily_unavailable", "too many sign-ins started from this address — wait a few minutes and try again");
    // The code to be pasted: this browser may be on another computer than the terminal (SSH), so its network is
    // not shown as where the sign-in was asked from (Codex). A loopback browser is the terminal's own computer.
    const paste = new URL(redirectUri).origin === new URL(dashboard).origin;
    let row;
    try {
      row = await beginCliLogin(q.get("hostname") ?? "", paste ? {} : requestOrigin(req), { pkce: true });
    } catch (err) {
      // The install's waiting sign-ins full: said back to the app, which is waiting at its redirect (Codex). A store
      // that failed is the server error it is.
      if (err instanceof SignInsFull) return back("temporarily_unavailable", "too many sign-ins are waiting — try again in a few minutes");
      throw err;
    }
    const sealed = sealAuthorize(
      { code: row.code, id: row.id, clientId: CLI_CLIENT_ID, redirectUri, challenge: q.get("code_challenge")!, state, until: Date.parse(row.createdAt) + APPROVE_WINDOW_MS },
      signInSecret(),
    );
    const page = new URL("/cli/authorize", dashboard);
    page.searchParams.set("code", row.code);
    page.searchParams.set("request", sealed);
    // Only the page's words: the code comes back to be pasted, not to a waiting terminal (the redirect is sealed).
    if (paste) page.searchParams.set("paste", "1");
    return NextResponse.redirect(page, { status: 302, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (err) {
    return errorResponse(err);
  }
}
