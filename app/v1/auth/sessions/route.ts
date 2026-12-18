import { versionedJson } from "@/server/api-version";
// The sessions you are signed in on, and ending them.
//
// GET  lists your live sessions, marking the one making the request.
// DELETE ends them: one by id, or every OTHER one — never the device asking,
//        because signing yourself out while trying to secure your account is
//        a surprise, not a security feature.

import { NextRequest, NextResponse } from "next/server";
import { verifySession, sessionIdOf, SESSION_COOKIE, endSessions, endSession } from "@/server/users";
import { listSessions, revocable } from "@/server/sessions";
import { audit } from "@/server/audit";
import { sessionUser, errorResponse, refuse } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { jsonObject } from "@/server/body";

export async function GET(req: NextRequest) {
  try {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    const user = await verifySession(token);
    if (!user) return refuse("sign in first", 401);
    if (!revocable()) {
      // Say so rather than returning an empty list, which would read as "you are
      // signed in nowhere" when the truth is "this install cannot tell".
      return versionedJson(req, { revocable: false, current: null, sessions: [] });
    }
    const current = sessionIdOf(token);
    // A support view is of one account (FOL-464): the owner's devices in the
    // other accounts they are in are not that account's to show.
    const sessions = (await listSessions(user.id)).filter((s) => !user.viewAs || s.tenant === user.tenant);
    return versionedJson(req, {
      revocable: true,
      current,
      sessions: sessions.map((s) => ({ ...s, isCurrent: s.id === current })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    const user = await sessionUser(req);
    if (user instanceof Response) return user;
    if (!user) return refuse("sign in first", 401);
    if (!revocable()) {
      return refuse("this install has no database, so sessions cannot be ended individually", 409);
    }

    const current = sessionIdOf(token);
    const body = (await jsonObject(req, { optional: true })) as { id?: string; others?: boolean };
    const notText = refuseNonText(body, "id");
    if (notText) return notText;

    if (body.others) {
      const n = await endSessions(user.id, current ?? undefined);
      await audit("session.revoked", {
        actor: user.email,
        tenant: user.tenant,
        detail: { scope: "others", count: n },
      });
      return NextResponse.json({ ok: true, ended: n });
    }

    if (!body.id) return refuse("which session?", 400);
    if (body.id === current) {
      return refuse("that is this device — use sign out instead", 400);
    }
    const done = await endSession(user.id, body.id);
    if (done) {
      await audit("session.revoked", {
        actor: user.email,
        tenant: user.tenant,
        subject: body.id,
        detail: { scope: "one" },
      });
    }
    return NextResponse.json({ ok: done, ended: done ? 1 : 0 });
  } catch (err) {
    return errorResponse(err);
  }
}
