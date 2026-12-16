// Which address an app signing in was given (server/oauth-sign-in.ts): the API name it reached
// (api.foldrun.io, api.cloudagent.ir, the Iran front — aliasReached), else the install's own address.
// Claude Desktop refuses any endpoint off the address it was given, so every link in a sign-in's answers is
// on this one; the person's approval page is always the brand's dashboard (publicOrigin).

import type { NextRequest } from "next/server";
import { publicOrigin } from "./auth-flows.ts";
import { aliasReached } from "./mcp-oauth.ts";

export function signInBase(req: NextRequest): string {
  const origin = publicOrigin(req);
  return aliasReached(origin, req.headers) ?? origin;
}

/** Whether this request reached one of the API's names rather than the dashboard's own. */
export function onApiName(req: NextRequest): boolean {
  return aliasReached(publicOrigin(req), req.headers) !== null;
}
