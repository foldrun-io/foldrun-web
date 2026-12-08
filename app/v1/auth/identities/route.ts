// The GitHub and GitLab accounts you sign in with, and removing one
// (FOL-767; the links themselves are made at sign-in, FOL-539).
//
//   GET    → { identities: [{ provider, kind, host, subject, login, linkedAt }], keepsLast }
//   DELETE { provider, subject } → { ok, removed, endedSessions }
//
// Reading is the person's own: the signed-in session, or the person behind
// this machine's `foldrun login` (as name and timezone). Removing changes how
// a person signs in, so it is the browser session's alone, as password,
// email, two-step sign-in and sessions are: no key, not even that one.
//
// The last link is removable whenever this install can mail a sign-in code
// (a database and a mail key: every hosted install), because the emailed
// code to the person's address is always a way back in (an address not yet
// verified is mailed a reset link instead, login-codes.ts). An install
// that cannot mail one keeps the last link (409, keepsLast: true): a person
// who signed up through the provider has no password they know.
//
// Removing a link also ends the person's other sessions that were signed in
// through that provider (GitHub, or GitLab), so removing an account someone
// else took over also signs that someone out. The session asking stays.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, personOf, refuse, sessionUser } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { jsonObject } from "@/server/body";
import { audit } from "@/server/audit";
import { codeSignInAvailable } from "@/server/login-codes";
import { listSessions, revokeSession } from "@/server/sessions";
import { signInIdentitiesOf, unlinkOwnSignInIdentity } from "@/platform/sign-in-identities";

/** What a stored provider key ("github", "gitlab:<host>") reads as. */
function describe(provider: string): { kind: "github" | "gitlab"; host: string } {
  return provider === "github" ? { kind: "github", host: "github.com" } : { kind: "gitlab", host: provider.slice("gitlab:".length) };
}

export async function GET(req: NextRequest) {
  try {
    const user = await personOf(req);
    if (user instanceof Response) return user;
    if (!user) return refuse("sign in first", 401);
    const rows = await signInIdentitiesOf(user.id);
    return NextResponse.json({
      identities: rows
        .sort((a, b) => a.linkedAt.localeCompare(b.linkedAt))
        .map((r) => ({ provider: r.provider, ...describe(r.provider), subject: r.subject, login: r.login, linkedAt: r.linkedAt })),
      keepsLast: !codeSignInAvailable(),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await sessionUser(req);
    if (user instanceof Response) return user;
    if (!user) return refuse("removing a sign-in is done signed in, in the browser: Profile → Security", 401);
    const body = (await jsonObject(req)) as { provider?: unknown; subject?: unknown };
    const notText = refuseNonText(body, "provider", "subject");
    if (notText) return notText;
    const provider = typeof body.provider === "string" ? body.provider : "";
    const subject = typeof body.subject === "string" ? body.subject : "";
    if (!provider || !subject) return refuse("which sign-in? { provider, subject }, as GET lists them", 400);
    let removed: boolean;
    try {
      removed = await unlinkOwnSignInIdentity(user.id, provider, subject, { keepOne: !codeSignInAvailable() });
    } catch (err) {
      if ((err as { status?: number }).status === 409) return refuse((err as Error).message, 409);
      if (/^not a (sign-in provider|provider's id)/.test((err as Error).message)) return refuse("not one of your sign-ins", 404);
      throw err;
    }
    if (!removed) return refuse("not one of your sign-ins", 404);
    const kind = describe(provider).kind;
    const here = user.session?.id ?? null;
    let endedSessions = 0;
    for (const s of await listSessions(user.id)) if (s.method === kind && s.id !== here && (await revokeSession(user.id, s.id))) endedSessions++;
    await audit("identity.unlinked", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { provider, providerId: subject, by: "person", endedSessions } });
    return NextResponse.json({ ok: true, removed: true, endedSessions });
  } catch (err) {
    return errorResponse(err);
  }
}
