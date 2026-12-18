// Where the provider sends the browser back. The state nonce is single-use,
// expiring and bound to the tenant that started; the consent is also bound to
// the browser that started it (a cookie, server/oauth-browser.ts), and the
// provider's `iss` is checked when it sends one (RFC 9207). The outcome goes
// to the dashboard page that started the flow.

import { NextRequest, NextResponse } from "next/server";
import { completeOAuthConnect } from "@/platform/oauth-connect";
import { errorStatus } from "@/server/api";
import { publicOrigin } from "@/server/auth-flows";
import { bindingCookie, callbackUri, destinationCookie } from "@/server/oauth-browser";
import { OAUTH_CONNECTIONS_PATH } from "@/shared/oauth-connection-location";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const state = params.get("state");
  const binding = state ? req.cookies.get(bindingCookie(state))?.value : undefined;
  const destination = state && binding ? req.cookies.get(destinationCookie(state))?.value : undefined;
  // The start writes an internal destination alongside the binding. Restrict
  // it to this one page even if a cookie with that name is supplied by hand.
  const safeDestination = destination?.startsWith(`${OAUTH_CONNECTIONS_PATH}?`) ? destination : "/dashboard/settings";
  const settings = new URL(safeDestination, publicOrigin(req));
  const finish = () => {
    const res = NextResponse.redirect(settings);
    if (state && binding) {
      res.cookies.set(bindingCookie(state), "", { path: "/v1/oauth/callback", maxAge: 0 });
      if (destination) res.cookies.set(destinationCookie(state), "", { path: "/v1/oauth/callback", maxAge: 0 });
    }
    return res;
  };

  const providerError = params.get("error");
  if (providerError) {
    // The provider's words are shown only to the browser that started this
    // consent (its binding cookie): anyone can craft a link to this URL, and
    // its error_description used to appear on the victim's Settings page as
    // if the platform had said it (30 Oct 2026).
    settings.searchParams.set(
      "connect_error",
      binding ? (params.get("error_description") ?? providerError).slice(0, 300) : "the provider did not complete the connection — start it again from Settings",
    );
    return finish();
  }

  const code = params.get("code");
  if (!code || !state) {
    settings.searchParams.set("connect_error", "the provider sent no code back");
    return finish();
  }

  try {
    // The token exchange must name the redirect_uri the authorisation used,
    // and start/reconnect use FOLDRUN_OAUTH_CALLBACK_URL when it is set.
    const result = await completeOAuthConnect(state, code, callbackUri(req), {
      binding,
      iss: params.get("iss"),
    });
    settings.searchParams.set("connected", result.name);
    if (result.stored === "static") settings.searchParams.set("connected_static", "1");
    return finish();
  } catch (err) {
    // errorStatus hides an internal error's text; a URL is no place for it.
    const { message } = errorStatus(err);
    settings.searchParams.set("connect_error", message);
    return finish();
  }
}
