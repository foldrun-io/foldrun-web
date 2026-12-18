import { versionedJson } from "@/server/api-version";
// A team's GitHub and GitLab connections, for its repositories (FOL-767;
// server/repo-connect.ts says how a connection is made).
//
//   GET                                  → { connections, offered: { github, gitlab } }
//   POST { provider, existing?: true }   → { url }: where to send the browser
//
// Anyone in the team reads the list (no token is in it). Connecting is an
// owner's or admin's, signed in or through their own `foldrun login`: the
// URL names that person, and only that person, signed in, can finish it.
// `existing: true` (GitHub) picks an installation the person's GitHub
// account already has instead of installing the App again.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requirePerson, requireTenant } from "@/server/api";
import { jsonObject } from "@/server/body";
import { hostBrand } from "@/server/brand";
import { listRepoConnections } from "@/platform/repo-connections";
import { teamWide, callbackUrl, githubApp, githubAuthorizeUrl, githubInstallUrl, gitlabApp, gitlabAuthorizeUrl, isRepoProvider, notOffered, pkce, repoProvidersOffered, sealState } from "@/server/repo-connect";

export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant(req);
    return versionedJson(req, { connections: await listRepoConnections(tenant), offered: repoProvidersOffered(hostBrand(req)) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePerson(req, "secrets:write", { cliLogin: true });
    teamWide(actor);
    const body = await jsonObject(req);
    if (!isRepoProvider(body.provider)) return refuse("provider is github or gitlab", 400);
    if (body.existing !== undefined && typeof body.existing !== "boolean") return refuse("existing is true or false", 400);
    const brand = hostBrand(req);
    const redirectUri = callbackUrl(brand, body.provider, req);
    if (body.provider === "github") {
      const app = githubApp(brand);
      if (!app) throw notOffered("github");
      if (body.existing) {
        const { verifier, challenge } = pkce();
        const state = sealState({ p: "github", b: brand, t: tenant, u: actor.id, m: "existing", v: verifier, r: redirectUri });
        return NextResponse.json({ url: githubAuthorizeUrl(app, { redirectUri, state, challenge }) });
      }
      return NextResponse.json({ url: githubInstallUrl(app, sealState({ p: "github", b: brand, t: tenant, u: actor.id, m: "install", r: redirectUri })) });
    }
    const app = gitlabApp(brand);
    if (!app) throw notOffered("gitlab");
    const { verifier, challenge } = pkce();
    const state = sealState({ p: "gitlab", b: brand, t: tenant, u: actor.id, m: "existing", v: verifier, r: redirectUri });
    return NextResponse.json({ url: gitlabAuthorizeUrl(app, { redirectUri, state, challenge }) });
  } catch (err) {
    return errorResponse(err);
  }
}
