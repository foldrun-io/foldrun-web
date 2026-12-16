import { cookies } from "next/headers";
import { can } from "@/platform/permissions";
import { allowedWorkspaces, roleOfUser, seesTokens, SESSION_COOKIE, verifySession } from "./users.ts";

// Batches belong to a whole team. Recheck the signed-in team and its scope
// on the download and cancel as well as on the page that links to them.
export async function batchViewer(tenant: string) {
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!seesTokens(session)) return null;
  if (!session) return { mayCancel: true }; // explicit local dev mode
  if (session.tenant !== tenant) return null;
  const standing = session.session?.standing;
  const scope = standing ? standing.workspaces : await allowedWorkspaces(tenant, session.id);
  if (scope !== null) return null;
  const role = standing?.role ?? await roleOfUser(tenant, session.id);
  return role ? { mayCancel: can(role, "run:start") } : null;
}
