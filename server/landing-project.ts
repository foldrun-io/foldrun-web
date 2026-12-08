// The project a person lands in after signing up (FOL-713 step 6): shared by
// the sign-up form and a sign-up through GitHub or GitLab.
import { withProjectLock } from "@/server/workspace-cap";
import { opsError } from "@/lib/ops-log.ts";
import { listWorkspaces, saveWorkspace, templateFiles } from "@/lib/store";

/** The project a new member lands in (FOL-713 step 6): the team's first, or
 *  a `home` made under the plan's project lock when it has none. The person
 *  exists already, so nothing here may fail the sign-up (Codex code r1 #4,
 *  r2 #3, r3 #3): if it cannot be done now, they land with none. */
export async function landingProject(tenant: string): Promise<string | null> {
  try {
    const first = listWorkspaces(tenant)[0]?.name;
    if (first) return first;
    return await withProjectLock(tenant, (room) => {
      const now = listWorkspaces(tenant)[0]?.name ?? [...room.names][0];
      if (now) return now;
      room.assertRoom();
      saveWorkspace(tenant, "home", templateFiles("home"));
      return "home";
    });
  } catch (err) {
    opsError("auth.signup_home_not_made", err, { tenant }, "warn");
    return null;
  }
}
