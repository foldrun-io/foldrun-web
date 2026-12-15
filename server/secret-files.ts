// A file a run saved holding one of its secrets (FOL-808) is kept as
// written, and read only by those who could fix it: editors and above. A
// viewer is refused with the reason, which names the secret, never its
// value. Every door that hands a stored file's bytes to a person asks here.

import { ApiError } from "@/server/api";
import { can, type Role } from "@/platform/permissions";

export function assertMayReadFile(record: { path: string; secret?: string }, actor: { role: Role; readOnly?: boolean }): void {
  // A read-only caller (a support view, a read-only grant) is not one who
  // could fix it, whatever its role says.
  if (!record.secret || (can(actor.role, "workspace:write") && !actor.readOnly)) return;
  throw new ApiError(`${record.path} holds a secret (${record.secret}); only editors and above can open it`, 403);
}
