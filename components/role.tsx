"use client";

// The signed-in person's role, once per session, and one question every
// control asks of it: may I?
//
// The answer comes from the same table the API refuses with
// (core/src/permissions.ts), so a control the dashboard draws is one the
// server will honour and a control it withholds is one the server would 403.
// Drawn-but-disabled, with the reason on hover, rather than hidden: a page
// with no Run button reads as "running is not a thing here", which is a worse
// lesson than "you cannot".

import { $t } from "@/i18n";
import { createContext, useContext, type ReactNode } from "react";
import { can, type Action, type Role } from "@/platform/permissions";

const RoleContext = createContext<Role>("owner");
// Whether the person may see every project (scope null). Account-wide pages
// (Diagnostics, FOL-650) are left out of the menu for a member limited to some.
const AccountWideContext = createContext<boolean>(true);
// Whether this session may read team-wide tokens (not a support view, not
// waiting to confirm): the same rule as viewerSeesTokens on the server.
const SeesTokensContext = createContext<boolean>(true);
/** Who is signed in (their id), for what is kept per person in this tab. */
const ViewerIdContext = createContext<string>("");

export function RoleProvider({ role, accountWide = true, seesTokens = true, viewerId = "", children }: { role: Role; accountWide?: boolean; seesTokens?: boolean; viewerId?: string; children: ReactNode }) {
  return (
    <RoleContext.Provider value={role}>
      <AccountWideContext.Provider value={accountWide}><SeesTokensContext.Provider value={seesTokens}><ViewerIdContext.Provider value={viewerId}>{children}</ViewerIdContext.Provider></SeesTokensContext.Provider></AccountWideContext.Provider>
    </RoleContext.Provider>
  );
}

export function useViewerId(): string {
  return useContext(ViewerIdContext);
}

export function useAccountWide(): boolean {
  return useContext(AccountWideContext);
}

export function useSeesTokens(): boolean {
  return useContext(SeesTokensContext);
}

export function useRole(): Role {
  return useContext(RoleContext);
}

export function useCan(action: Action): boolean {
  return can(useContext(RoleContext), action);
}

/** The sentence a disabled control shows on hover. */
export function needs(action: Action): string {
  const least = { "workspace:read": "viewer", "workspace:write": "editor", "run:start": "editor", "instructions:write": "admin" } as Record<string, string>;
  return $t("components.role.yourRoleCannotDoThisIt", { v0: String(least[action] ?? $t("components.role.aHigherRole")) });
}
