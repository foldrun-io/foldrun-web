// The R1 renames as plain path prefixes (server/legacy-routes.ts has the
// alias table, its sign-in and its sunset). Pure: no server imports, so
// public-names.ts, which client components read, may use it.

/** The new path for an old one, or null when it is not an R1 path. */
export function legacyTarget(pathname: string): string | null {
  if (pathname === "/v1/account") return "/v1/organization/defaults";
  if (pathname === "/v1/cli/team") return "/v1/cli/organization";
  const m = /^\/v1\/(workspaces|account|team|library|hooks|knowledge|memory|tools)(\/.*)?$/.exec(pathname);
  if (!m) return null;
  const rest = m[2] ?? "";
  if (m[1] === "workspaces") return "/v1/projects" + rest;
  if (m[1] === "account" || m[1] === "team" || m[1] === "library") return "/v1/organization" + rest;
  return `/v1/organization/${m[1]}${rest}`;
}
