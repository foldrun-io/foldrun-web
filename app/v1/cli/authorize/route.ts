// `foldrun login`, step two: the person, signed in, confirms the code.
//
//   GET  ?code=       what the page shows before deciding: the machine, when
//                     and from where it asked (when known), whether that is
//                     the network this browser is on, and until when it can
//                     be approved
//   POST { code, decision }   approve mints a key at this person's role; deny ends it
//   POST { code, decision, request }   an app's OAuth sign-in (server/oauth-sign-in.ts): `request` is what
//                     /v1/signin/authorize sealed; the answer adds `redirect`, where the browser goes next
//                     (the authorization code, or the refusal, back to the app)
//
// Device-code phishing (RFC 8628 §5.4): someone runs `foldrun login`, sends
// a person the link and waits for them to approve it. So the page shows
// where the request came from beside a plain warning, and a request older
// than ten minutes cannot be approved (410) — long enough to confirm one's
// own terminal, short for a code carried to someone else (30 Oct 2026).
//
// A session, never a key: a key authorising another key would let a leaked
// CI key mint itself successors. Every role may sign its own CLI in — this
// is not managing keys, it is being yourself on another machine.

import { NextRequest, NextResponse } from "next/server";
import { versionedJson } from "@/server/api-version";
import { roleOfUser, allowedWorkspaces } from "@/server/users";
import { normaliseCode, signInSecret, describeCliLogin, decideCliLogin, requestOrigin, mayGrantModels, logCliLoginLookedUp, logCliLoginDecided } from "@/server/cli-login";
import { CLI_MODEL_GRANT, sessionCredential } from "@/server/auth";
import { errorResponse, sessionUser, refuse, refuseWith } from "@/server/api";
import { ACCOUNT_MOVED } from "@/server/auth";
import { jsonObject } from "@/server/body";
import { billing } from "@/platform/billing";
import { openAuthorize, redirectAfter } from "@/server/oauth-sign-in";

export async function GET(req: NextRequest) {
  try {
    const code = req.nextUrl.searchParams.get("code") ?? "";
    const row = await describeCliLogin(code);
    if (!row) return refuse("no such sign-in request — it may have expired; run `foldrun login` again", 404);
    // Whether the browser looking is on the network that asked: null when
    // either side is not known.
    const here = requestOrigin(req).network;
    // Model access (one key): what the sign-in could also spend, and
    // whether the person looking may give it — false when no one is signed
    // in here, or their role or workspaces do not reach the whole account.
    const user = await sessionUser(req).catch(() => null);
    // `peek=1`: the page asking which kind of request a link names (to fill Claude Desktop's code in), before
    // anyone typed anything — not a lookup of a typed code (Codex).
    if (req.nextUrl.searchParams.get("peek") !== "1") logCliLoginLookedUp(row.code, { phase: row.status, signedIn: Boolean(user && !(user instanceof Response)), sameNetwork: here && row.requestedFrom ? here === row.requestedFrom : null });
    const person = user && !(user instanceof Response) ? { role: (await roleOfUser(user.tenant, user.id)) ?? "viewer", workspaces: await allowedWorkspaces(user.tenant, user.id) } : null;
    const offered = person ? mayGrantModels(person) : false;
    // One wallet: the page then says the sign-in spends the organization's credits.
    const oneWallet = offered && user && !(user instanceof Response) ? Boolean((await billing().walletFacts?.(user.tenant).catch(() => null))?.wallet) : false;
    const modelAccess = { offered, ...CLI_MODEL_GRANT, ...(oneWallet ? { oneWallet } : {}) };
    return versionedJson(req, { ...row, sameNetwork: here && row.requestedFrom ? here === row.requestedFrom : null, modelAccess });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  // Every answer to a valid decision is traced once (15 Dec 2026, Codex), from the body as this route reads
  // it: a request whose body is not a decision is no attempt, and is not traced.
  let seen: { code: string; kind: "approve" | "deny" } | null = null;
  let traced = false;
  const trace = async (outcome: string, matched?: boolean) => {
    if (!seen || traced) return;
    traced = true;
    await logCliLoginDecided(seen.code, { kind: seen.kind, outcome }, { matched });
  };
  try {
    const user = await sessionUser(req);
    if (user instanceof Response) return user;
    if (!user) return refuse("sign in first", 401);
    // A JSON object with a string code, or 400: a `null` body, or a code
    // that is not a string, used to reach the lookup and answer 500.
    const body = await jsonObject(req);
    if (typeof body.code !== "string" || !body.code) return refuse("expected { code }", 400);
    // Absent means approve, as it always has (the sign-in page and the
    // CLI's own end-to-end test send none). A word is one of exactly two:
    // anything else used to approve too, so a typo ("reject") minted a key.
    const decision = body.decision === undefined ? "approve" : body.decision;
    if (decision !== "approve" && decision !== "deny") {
      return refuse("expected { decision: \"approve\" | \"deny\" } (or none, to approve)", 400);
    }
    seen = { code: body.code, kind: decision };
    // An app's OAuth sign-in: what it asked for, sealed by /v1/signin/authorize, for this very request.
    const asked = body.request === undefined ? null : openAuthorize(body.request, signInSecret());
    if (body.request !== undefined && (!asked || asked.code !== normaliseCode(body.code))) {
      await trace("too-old");
      return refuseWith("this sign-in request is more than ten minutes old, or not this page's — start the sign-in again from the app", 410, { code: "too_old" });
    }
    // The person's yes to model access, shown its limits on the page. Absent
    // is no: a sign-in approved without the page's word is a platform key.
    if (body.models !== undefined && typeof body.models !== "boolean") return refuse("models is true or false", 400);
    const role = (await roleOfUser(user.tenant, user.id)) ?? "viewer";
    const workspaces = await allowedWorkspaces(user.tenant, user.id);
    // What the page said the terminal would get (`shown.role`): a yes is to
    // that, never to a role the person was given since (FOL-464, Codex).
    const shown = (body.shown ?? null) as { role?: unknown; models?: unknown } | null;
    if (decision === "approve" && shown && typeof shown === "object" && typeof shown.role === "string" && shown.role !== role) {
      await trace("account-moved");
      return refuseWith("your role or projects here changed since this page was drawn — reload it to see what you would be granting", ACCOUNT_MOVED, { code: "account_moved" });
    }
    // Whether the page said this sign-in calls foldrun's models: a yes is to
    // that. There is no choice to untick (koder is locked to the platform,
    // owner, 29 Nov 2026), so a page that said otherwise — drawn before the
    // person's projects widened, or an older page sending `models: false` —
    // is asked to reload rather than granted what it did not show (Codex).
    if (decision === "approve") {
      const grants = mayGrantModels({ role, workspaces });
      const saidModels = shown && typeof shown === "object" && typeof shown.models === "boolean" ? shown.models : body.models === false ? false : undefined;
      if (saidModels !== undefined && saidModels !== grants) {
        await trace("account-moved");
        return refuseWith("what this sign-in may do changed since this page was drawn — reload it to see what you would be granting", ACCOUNT_MOVED, { code: "account_moved" });
      }
    }
    const outcome = await decideCliLogin(body.code, decision, { tenant: user.tenant, email: user.email, role, workspaces }, {
      models: body.models === true,
      ...(asked ? { pkce: { clientId: asked.clientId, redirectUri: asked.redirectUri, challenge: asked.challenge }, pkceRow: asked.id } : {}),
      credential: sessionCredential(user),
      recheck: async () => ({ role: (await roleOfUser(user.tenant, user.id)) ?? "viewer", workspaces: await allowedWorkspaces(user.tenant, user.id) }),
    });
    await trace(outcome, outcome !== "not-found");
    if (outcome === "too-old") {
      // `code` lets the approval page say it in the page's language (FOL-777: English on the Persian page).
      return refuseWith("this sign-in request is more than ten minutes old, so it can no longer be approved — approve only a code you started yourself just now; run `foldrun login` again", 410, { code: "too_old" });
    }
    if (outcome === "not-found") {
      return refuse("no such sign-in request — it may have expired or already been decided", 404);
    }
    // Back to the app: the code is the row's id, which only the verifier collects (/v1/signin/token).
    if (asked) return NextResponse.json({ ok: true, status: outcome, redirect: redirectAfter(asked, outcome === "approved" ? { code: asked.id } : { error: "access_denied", description: "the sign-in was denied in the browser" }) });
    return NextResponse.json({ ok: true, status: outcome });
  } catch (err) {
    await trace("refused").catch(() => {});
    return errorResponse(err);
  }
}
