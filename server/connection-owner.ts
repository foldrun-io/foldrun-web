// Whose connected app is it (FOL-682)? A connection (server/mcp-oauth.ts
// grant) belongs to the person who approved it, by their user id in this
// account, never by an email (an address can move to someone else). A
// signed-in person is themselves; a person's own `foldrun login` key is that
// person while still a member (cliLoginPerson); any other key and a support
// view own none. Managing another person's needs keys:manage.

import type { Actor } from "./auth.ts";
import { cliLoginPerson } from "./api.ts";
import type { GrantRecord } from "./mcp-oauth.ts";

export async function personIdOf(tenant: string, actor: Actor): Promise<string | null> {
  if (actor.readOnly) return null;
  if (actor.kind === "user") return actor.id;
  return (await cliLoginPerson(tenant, actor))?.id ?? null;
}

export const ownsConnection = (g: GrantRecord, personId: string | null) => personId !== null && g.userId === personId;
