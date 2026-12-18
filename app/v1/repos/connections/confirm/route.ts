import { versionedJson } from "@/server/api-version";
// Finishing a connection (FOL-767): the dashboard posts what the callback
// handed it (`pending`), as the signed-in person who started.
//
//   POST { pending, installationId? } → { connection, created } | { choose: [{ id, account, accountType }] }
//
// It binds only when the person signed in now is the one the connection was
// started for, still an owner or admin of that team, on that brand's host.
// So an install link handed to someone else ends nowhere. Each pending value
// connects once. Connections are team-wide: a member limited to some
// projects is refused. GitHub: the
// installation must be among those the person's own GitHub token listed
// (sealed in `pending`), and still the App's (asked as the App now); one
// installation belongs to one team (409 when another has it). With several
// to choose from and none named, the choices come back instead.

import { NextRequest } from "next/server";
import { errorResponse, refuse, requirePerson } from "@/server/api";
import { jsonObject } from "@/server/body";
import { hostBrand } from "@/server/brand";
import { audit } from "@/server/audit";
import { bindGithubInstallation, recordRepoDelivery, saveGitlabConnection, setGithubInstallationSuspended } from "@/platform/repo-connections";
import { githubApp, githubInstallation, gitlabApp, gitlabHost, gitlabRevoke, notOffered, openPending, teamWide } from "@/server/repo-connect";

export async function POST(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePerson(req, "secrets:write");
    teamWide(actor);
    const body = await jsonObject(req);
    const p = openPending(body.pending);
    if (!p) return refuse("this connection has expired or was not made here: start again", 400);
    if (p.t !== tenant || p.u !== actor.id || p.b !== hostBrand(req)) return refuse("this connection was started by someone else, or for another organization: start it yourself", 403);
    // Spent once, when it connects: the same value from browser history later does nothing.
    const spend = async () => {
      if (!(await recordRepoDelivery({ key: `pending:${p.b}:${p.n}`, tenant, connectionId: null, event: "pending", action: null, repo: null, ref: null, sha: null }))) throw Object.assign(new Error("this connection was already finished: start again to connect another"), { status: 409 });
    };
    if (p.p === "github") {
      const app = githubApp(p.b);
      if (!app) throw notOffered("github");
      const named = typeof body.installationId === "string" ? body.installationId : typeof body.installationId === "number" ? String(body.installationId) : null;
      if (!named && p.installations.length > 1) return versionedJson(req, { choose: p.installations });
      const pick = p.installations.find((i) => i.id === (named ?? p.installations[0].id));
      if (!pick) return refuse("that installation is not one your GitHub account showed", 403);
      const now = await githubInstallation(app, pick.id);
      if (!now) return refuse("GitHub no longer has that installation: install the App again", 404);
      await spend();
      const { connection, created } = await bindGithubInstallation({ tenant, brand: p.b, installationId: pick.id, account: now.account ?? pick.account, accountType: now.accountType ?? pick.accountType, createdBy: actor.id });
      const out = now.suspended ? await setGithubInstallationSuspended(p.b, pick.id, true) : connection;
      if (created) await audit("repo.connected", { actor: actor.name, tenant, subject: connection.id, detail: { provider: "github", account: connection.account, installation: pick.id, brand: p.b } });
      return versionedJson(req, { connection: out ?? connection, created });
    }
    const app = gitlabApp(p.b);
    if (!app) throw notOffered("gitlab");
    if (gitlabHost(app) !== p.host) return refuse("this platform's GitLab changed since you started: start again", 409);
    await spend();
    const { connection, created, replaced } = await saveGitlabConnection({ tenant, brand: p.b, host: p.host, userId: p.userId, account: p.account, tokens: p.tokens, createdBy: actor.id });
    // The same person connecting again: the pair it replaces goes back to GitLab.
    if (replaced) await Promise.all([gitlabRevoke(app, replaced.access), gitlabRevoke(app, replaced.refresh)]);
    await audit("repo.connected", { actor: actor.name, tenant, subject: connection.id, detail: { provider: "gitlab", account: connection.account, host: p.host, brand: p.b, again: !created } });
    return versionedJson(req, { connection, created });
  } catch (err) {
    return errorResponse(err);
  }
}
