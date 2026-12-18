// `foldrun sessions join`, and koder's, for a team this machine is not signed
// in to (FOL-689): a `foldrun login` key for another team the same person is
// a member of, from the one this machine holds. No second login, no switch
// away from their own team: the CLI keeps both.
//
//   POST { team, hostname? } → { key, team, email, role, workspaces, expiresAt }
//
// A person's own `foldrun login` key only (never a key made by hand, never a
// browser: the account menu moves a browser). The key is shown once, here:
// this route is not wrapped in idempotent(), so no Idempotency-Key replays it.
//
// OFF unless FOLDRUN_CLI_CROSS_TEAM=1 (9 Dec 2026 pre-prod review): one leaked
// `foldrun login` key (a stolen laptop, a pasted config) would otherwise mint,
// with no browser and no yes, an admin key with model spend in every other team
// its person is in. Until FOL-773 puts a browser approval before it, a person
// signs in to another team with `foldrun login` there.

import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { errorResponse, ApiError, requirePerson } from "@/server/api";
import { jsonObject } from "@/server/body";
import { refuseWhenLimited } from "@/server/limits";
import { mintTeamKey } from "@/server/cli-login";

/** Sign-ins one person may take into other teams in an hour: far above joining a few shared sessions. */
const PER_PERSON = { limit: 20, windowSec: 60 * 60 };

export async function POST(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePerson(req, "project:read", { cliLogin: true });
    if (!actor.via || actor.readOnly) throw new ApiError("this needs this machine's own `foldrun login` — a browser moves between organizations with the organization menu", 401);
    if (process.env.FOLDRUN_CLI_CROSS_TEAM !== "1") {
      throw new ApiError("signing this machine in to another organization without a browser is off — run `foldrun login` for that organization (FOL-773)", 403);
    }
    const limited = await refuseWhenLimited(`cli-team:${actor.id}`, PER_PERSON.limit, PER_PERSON.windowSec);
    if (limited) return limited;
    const body = (await jsonObject(req)) as { organization?: unknown; hostname?: unknown };
    const team = typeof body.organization === "string" ? body.organization.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(team)) throw new ApiError("organization is the name of an organization you are a member of", 400);
    const hostname = typeof body.hostname === "string" ? body.hostname : "";
    const got = await mintTeamKey({ tenant, keyId: actor.via.cliLoginKey, userId: actor.id, email: actor.name }, team, hostname);
    return versionedJson(req, got, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
