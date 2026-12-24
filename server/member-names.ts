// A member as other members of the organization see them: a name, never an id.

import { findMember } from "@/server/users";

/** Their name if they gave one, else their email. Never their id. */
export async function memberName(tenant: string, id: string, cache: Map<string, string>): Promise<string> {
  const known = cache.get(id);
  if (known !== undefined) return known;
  const u = id ? await findMember(tenant, { id }).catch(() => null) : null;
  const name = u ? [u.firstName, u.lastName].filter((x) => x && String(x).trim()).join(" ").trim() || u.email : "a former member";
  cache.set(id, name);
  return name;
}

/** memberName for one answer: each person looked up once. */
export function memberNames(tenant: string): (id: string) => Promise<string> {
  const cache = new Map<string, string>();
  return (id) => memberName(tenant, id, cache);
}
