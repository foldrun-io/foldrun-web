// Where GitHub (after installing the App, or authorising it) and GitLab
// (after authorising) send the browser back (FOL-767). Public: what lets a
// visit in is the sealed state it carries, made for one team and person.
//
// Nothing is bound here. GitHub: the person's code becomes their user
// token, which lists the App's installations THEY can see; the one GitHub
// named must be among them; the token is then given back. GitLab: the code
// becomes the token pair and the person's GitLab id. Either way the browser
// goes on to the dashboard with a sealed "pending" in the URL fragment, and
// the dashboard confirms it as the signed-in person
// (POST /v1/repos/connections/confirm).

import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/platform/cache";
import { clientIp } from "@/server/limits";
import { opsLog } from "@/lib/ops-log";
import {
  brandDashboard,
  dropGithubUserToken,
  githubApp,
  githubAuthorizeUrl,
  githubControls,
  githubLogin,
  githubUserInstallations,
  githubUserToken,
  gitlabApp,
  gitlabExchange,
  gitlabHost,
  gitlabRevoke,
  gitlabUser,
  isRepoProvider,
  newPendingId,
  openState,
  pkce,
  sealPending,
  sealState,
  type Pending,
} from "@/server/repo-connect";

const PER_IP = { limit: 40, windowSec: 15 * 60 };

export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (!isRepoProvider(provider)) return new NextResponse("not found", { status: 404 });
  const q = req.nextUrl.searchParams;
  const state = openState(q.get("state"));
  // Without our own state there is nowhere trusted to send the browser.
  if (!state || state.p !== provider) return new NextResponse("This link has expired or was not made here. Start again from Organization settings → Git.", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  const back = (what: Record<string, string>) => {
    const u = new URL(`${brandDashboard(state.b, req)}/dashboard/settings`);
    u.searchParams.set("tab", "git");
    u.hash = new URLSearchParams(what).toString();
    return NextResponse.redirect(u.toString(), 303);
  };
  const fail = (reason: string) => {
    opsLog("warn", "repo.connect_refused", { provider, reason, tenant: state.t });
    return back({ error: reason });
  };
  try {
    const ip = clientIp(req);
    if (ip && !(await rateLimit(`repo-connect:callback:ip:${ip}`, PER_IP.limit, PER_IP.windowSec)).allowed) return fail("busy");
    if (q.get("error")) return fail(q.get("error") === "access_denied" ? "denied" : "refused");
    const code = q.get("code");
    let pending: Pending;
    if (provider === "github") {
      const app = githubApp(state.b);
      if (!app) return fail("not_offered");
      // An organisation's member asked its owners to install: nothing to bind yet.
      if (q.get("setup_action") === "request") return back({ requested: "1" });
      const named = q.get("installation_id") ?? state.i ?? null;
      if (named !== null && !/^[0-9]{1,20}$/.test(named)) return fail("state");
      if (!code || code.length > 512) {
        // The App installed without asking the person to authorise: ask now,
        // so their own token can show they see the installation.
        if (!named) return fail("state");
        const { verifier, challenge } = pkce();
        const again = sealState({ ...state, m: "existing", v: verifier, i: named });
        return NextResponse.redirect(githubAuthorizeUrl(app, { redirectUri: state.r, state: again, challenge }), 303);
      }
      const token = await githubUserToken(app, code, state.r, state.v);
      let seen;
      let ours;
      try {
        seen = await githubUserInstallations(token);
        const visible = named ? seen.filter((i) => i.id === named) : seen;
        if (named && !visible.length) return fail("not_visible");
        if (!visible.length) return fail("none");
        // Seeing one is not owning it: the person must be the account, or an admin of the organisation.
        const me = await githubLogin(token);
        ours = [];
        for (const i of visible.slice(0, 50)) if (await githubControls(token, me, i)) ours.push(i);
      } finally {
        await dropGithubUserToken(app, token);
      }
      if (!ours.length) return fail("not_admin");
      pending = { p: "github", b: state.b, t: state.t, u: state.u, n: newPendingId(), installations: ours };
    } else {
      const app = gitlabApp(state.b);
      if (!app) return fail("not_offered");
      if (!code || code.length > 512 || !state.v) return fail("state");
      const tokens = await gitlabExchange(app, code, state.r, state.v);
      let who;
      try {
        who = await gitlabUser(app, tokens.access);
      } catch (err) {
        await gitlabRevoke(app, tokens.access);
        throw err;
      }
      pending = { p: "gitlab", b: state.b, t: state.t, u: state.u, n: newPendingId(), host: gitlabHost(app), userId: who.id, account: who.username, tokens };
    }
    return back({ connect: sealPending(pending) });
  } catch (err) {
    opsLog("warn", "repo.connect_failed", { provider, tenant: state.t, error: (err as Error).message });
    return back({ error: (err as { status?: number }).status === 400 ? "refused" : "unavailable" });
  }
}
