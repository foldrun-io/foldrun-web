// The dashboard's navigation, as data (UI refactor, Nov 2026). The sidebar,
// the bar's title, the phone menu and the tests all read this one place.
//
// The shape is cloudhost's (Vercel's): on an account page the sidebar lists
// the account's doors; inside a workspace it becomes that workspace's own
// list, with a way back to all workspaces at the top — the way a cloudhost
// project page puts the project's sections in the sidebar. Sections are
// separated by a hairline and, after the first, carry a title as cloudhost's
// do (Compute, Messaging). Inside a project every kind an agent uses has its
// own door (owner, 4 Dec 2026): Tools, Hooks, Skills under Capabilities;
// Knowledge, Memory, State, Storage under Data; Files is the whole tree.

import { $t } from "@/i18n";
import { kindsAt } from "@/lib/kinds";
import { isDoorTab } from "@/app/dashboard/settings/tabs";
import type { LibraryKind } from "@/lib/library";

/** Path segments directly under /dashboard that are account-level, not a workspace. */
export const ACCOUNT_SEGMENTS = new Set(["", "runs", "storage", "settings", "profile", "library", "graph", "observe", "diagnostics", "issues", "inbox", "usage", "wallet", "billing", "help", "docs", "whats-new", "connect", "limits", "welcome"]);

/** The workspace a dashboard path is inside, or null on an account page. */
export function workspaceOf(pathname: string): string | null {
  const segment = pathname.split("/")[2] ?? "";
  return segment && !ACCOUNT_SEGMENTS.has(segment) ? segment : null;
}

export type NavIcon =
  | "overview" | "runs" | "observe" | "flows" | "agents" | "evals" | "files" | "tools" | "storage"
  | "checks" | "graph" | "history" | "settings" | "workspaces" | "inbox" | "issues" | "library" | "usage" | "billing" | "keys"
  | "hooks" | "skills" | "knowledge" | "memory" | "state" | "deliveries" | "a2a" | "outbound" | "mcp" | "apps"
  | "waysIn" | "remotes" | "servers" | "services" | "endpoints" | "serviceAccounts";

export type NavItem = {
  name: string;
  href: string;
  icon: NavIcon;
  on: boolean;
  /** It has pages under it: a chevron on the end. */
  more?: boolean;
  /** A count in a small amber pill. */
  badge?: number;
};
export type NavSection = { title?: string; items: NavItem[] };
export type Nav = {
  /** Inside a workspace: the way back to every workspace. */
  back?: { label: string; href: string };
  sections: NavSection[];
  /** The door this page belongs to — the bar's title. */
  current?: NavItem;
};

/** The nouns an agent reads and uses, in the one order every surface lists
 *  them (the library, the asset pages, the tabs): the kinds table's own,
 *  less scripts — a script tool carries its code in its folder, so code is
 *  material a tool holds, not a shelf anyone picks from. */
export const NOUN_ORDER = kindsAt("account").filter((k) => k !== "scripts");

const withCurrent = (nav: Omit<Nav, "current">): Nav => ({ ...nav, current: nav.sections.flatMap((s) => s.items).find((i) => i.on) });

/** The kinds the cards page (/assets?kind=) lists, and the scopes that have a sidebar door of their own. */
const ASSET_KINDS: string[] = [...kindsAt("workspace").filter((k) => k !== "agents" && k !== "flows" && k !== "evals"), "state"]; // as app/dashboard/[workspace]/assets/page.tsx
const DOOR_SCOPES = ["tools", "hooks", "skills", "knowledge", "memory", "state"];

// In and Out (In/Out S1, FOL-786; plan foldrun-infra docs/in-out-plan.md):
// direction is who starts the call. In: something outside calls foldrun;
// Out: foldrun calls something outside. The Team and Project sidebars have the
// same shape, each listing what it owns. Schedules and watches are not outside
// callers, so Triggers belongs to Flows. Every address the earlier layouts
// used still lands, on the page that holds it now.

/** Flow endpoints' parts by ?tab=: every flow's own way in, the deliveries at
 *  them, and the flows outside agents call (with their keys). */
export const ENDPOINT_TABS = ["list", "deliveries", "a2a"] as const;
export type EndpointTab = (typeof ENDPOINT_TABS)[number];
export function endpointsTab(tab: string | null | undefined): EndpointTab {
  return (ENDPOINT_TABS as readonly string[]).includes(tab ?? "") ? (tab as EndpointTab) : "list";
}

const tenantQ = (tenant: string) => (tenant !== "default" ? `tenant=${encodeURIComponent(tenant)}` : "");
const withQ = (path: string, ...q: string[]) => {
  const query = q.filter(Boolean).join("&");
  return query ? `${path}?${query}` : path;
};
export const endpointsHref = (workspace: string, tab: EndpointTab, tenant = "default") =>
  withQ(`/dashboard/${workspace}/endpoints`, tab !== "list" ? `tab=${tab}` : "", tenantQ(tenant));
export const notificationsHref = (workspace: string, tenant = "default") => withQ(`/dashboard/${workspace}/notifications`, tenantQ(tenant));

export const triggersHref = (workspace: string, tenant = "default", activity = false, since?: string) =>
  withQ(`/dashboard/${workspace}/flows`, "tab=triggers", activity ? "view=activity" : "", typeof since === "string" && since ? `since=${encodeURIComponent(since)}` : "", tenantQ(tenant));

/** The current destination for a bookmarked Triggers URL. */
export function movedTriggersTab(workspace: string, { tab, tenant = "default", since, q, page }: {
  tab?: string | null; tenant?: string; since?: string; q?: string; page?: string;
}): string {
  if (tab === "deliveries" || tab === "a2a") return endpointsHref(workspace, tab, tenant);
  if (tab === "outbound") return notificationsHref(workspace, tenant);
  const href = triggersHref(workspace, tenant, tab === "activity", since);
  if (tab === "activity") return href;
  const list = new URLSearchParams();
  if (typeof q === "string" && q) list.set("q", q);
  if (typeof page === "string" && page) list.set("page", page);
  return list.size ? `${href}&${list}` : href;
}

/** Where an anchor on the Triggers page from before S1 lives now (old emails say `/triggers#deliveries`). */
export function movedTriggersAnchor(workspace: string, anchor: string, tenant = "default"): string | null {
  if (anchor === "deliveries") return `${notificationsHref(workspace, tenant)}#deliveries`;
  if (anchor === "filters") return `${endpointsHref(workspace, "deliveries", tenant)}#filters`;
  if (anchor === "a2a") return endpointsHref(workspace, "a2a", tenant);
  return null;
}

/** The Out parts read from a project's files (owner, 6 Dec 2026), by ?tab=.
 *  "in" is the team's API endpoints; a project's "in" moved to Flow endpoints. */
export const CONNECTION_TABS = ["in", "remotes", "mcp", "services"] as const;
export type ConnectionTab = (typeof CONNECTION_TABS)[number];
export function connectionsTab(tab: string | null | undefined): ConnectionTab {
  return (CONNECTION_TABS as readonly string[]).includes(tab ?? "") ? (tab as ConnectionTab) : "in";
}

export function workspaceNav(workspace: string, pathname: string, params: URLSearchParams, tenant: string): Nav {
  const first = tenant !== "default" ? `?tenant=${tenant}` : "";
  const amp = tenant !== "default" ? `&tenant=${tenant}` : "";
  const base = `/dashboard/${workspace}`;
  // A repeated parameter reaches the page as a list, which it treats as none; read it the same way.
  const one = (k: string) => (params.getAll(k).length === 1 ? params.get(k) : null);
  const kind = one("kind");
  const at = (p: string) => pathname === `${base}${p}` || pathname.startsWith(`${base}${p}/`);
  const scope = one("scope") ?? "";
  // The cards page shows Skills for a missing or unknown kind; light the door it shows.
  const cards = at("/assets") ? (ASSET_KINDS.includes(kind ?? "") ? kind : "skills") : null;
  // A kind opens as its scoped tree (/edit?scope=) or as cards (/assets?kind=); both light its door.
  const kindOn = (k: string) => (pathname === `${base}/edit` && scope === k) || cards === k;
  const connTab = at("/connections") ? connectionsTab(one("tab")) : null;
  const conn = (tab: ConnectionTab) => `${base}/connections?tab=${tab}${amp}`;
  // Files is the whole tree: lit on the editor unless a kind's own door is.
  const filesOn = pathname === `${base}/edit` && !DOOR_SCOPES.includes(scope);
  return withCurrent({
    back: { label: $t("components.nav-model.allWorkspace"), href: `/dashboard${first}` },
    sections: [
      {
        items: [{ name: $t("components.nav-model.overview"), href: `${base}${first}`, icon: "overview", on: pathname === base }],
      },
      {
        // Owner, 13 Dec 2026: what happened and what went wrong, one door each, no tabs.
        // Issues is the team's list narrowed to this project, on the project's own address.
        title: $t("components.nav-model.sectionMonitor"),
        items: [
          { name: $t("components.nav-model.issues"), href: `${base}/issues${first}`, icon: "issues", on: at("/issues") },
          { name: $t("components.nav-model.runs"), href: `${base}/runs${first}`, icon: "runs", on: at("/runs") },
          { name: $t("components.nav-model.observe"), href: `${base}/observe${first}`, icon: "observe", on: at("/observe") },
        ],
      },
      {
        title: $t("components.nav-model.sectionBuild"),
        items: [
          { name: $t("components.nav-model.flows"), href: `${base}/flows${first}`, icon: "flows", on: at("/flows") },
          { name: $t("components.nav-model.agents"), href: `${base}/agents${first}`, icon: "agents", on: at("/agents") },
        ],
      },
      {
        // Owner, 13 Dec 2026: check and evals have a menu of their own. Check is
        // static (the files, before anything runs); evals score agents and flows over time.
        title: $t("components.nav-model.sectionQuality"),
        items: [
          { name: $t("components.nav-model.checks"), href: `${base}/checks${first}`, icon: "checks", on: at("/checks") },
          { name: $t("components.nav-model.evals"), href: `${base}/evals${first}`, icon: "evals", on: at("/evals") },
        ],
      },
      {
        title: $t("components.nav-model.sectionCapabilities"),
        items: [
          { name: $t("components.nav-model.tools"), href: `${base}/assets?kind=tools${amp}`, icon: "tools", on: kindOn("tools") },
          { name: $t("components.nav-model.hooks"), href: `${base}/assets?kind=hooks${amp}`, icon: "hooks", on: kindOn("hooks") },
          { name: $t("components.nav-model.skills"), href: `${base}/assets?kind=skills${amp}`, icon: "skills", on: kindOn("skills") },
        ],
      },
      {
        title: $t("components.nav-model.sectionData"),
        items: [
          { name: $t("components.nav-model.knowledge"), href: `${base}/assets?kind=knowledge${amp}`, icon: "knowledge", on: kindOn("knowledge") },
          { name: $t("components.nav-model.memory"), href: `${base}/assets?kind=memory${amp}`, icon: "memory", on: kindOn("memory") },
          { name: $t("components.nav-model.state"), href: `${base}/assets?kind=state${amp}`, icon: "state", on: kindOn("state") },
          { name: $t("components.nav-model.storage"), href: `${base}/storage${first}`, icon: "storage", on: at("/storage") },
        ],
      },
      {
        title: $t("components.nav-model.sectionIn"),
        items: [
          // Every flow's own address (webhook, email, A2A), its token, checks and deliveries.
          { name: $t("components.nav-model.flowEndpoints"), href: endpointsHref(workspace, "list", tenant), icon: "endpoints", on: at("/endpoints") },
          // The project's own identities for partners' keys (In/Out S2): keys that do not end with the person who made them.
          { name: $t("components.nav-model.serviceAccounts"), href: `${base}/service-accounts${first}`, icon: "serviceAccounts", on: at("/service-accounts") },
        ],
      },
      {
        title: $t("components.nav-model.sectionOut"),
        items: [
          { name: $t("components.nav-model.flowNotifications"), href: notificationsHref(workspace, tenant), icon: "outbound", on: at("/notifications") },
          { name: $t("components.nav-model.mcpServers"), href: conn("mcp"), icon: "servers", on: connTab === "mcp" },
          { name: $t("components.nav-model.remoteAgents"), href: conn("remotes"), icon: "remotes", on: connTab === "remotes" },
          { name: $t("components.nav-model.apisServices"), href: conn("services"), icon: "services", on: connTab === "services" },
        ],
      },
      {
        title: $t("components.nav-model.sectionProject"),
        items: [
          { name: $t("components.nav-model.files"), href: `${base}/edit${first}`, icon: "files", on: filesOn },
          { name: $t("components.nav-model.graph"), href: `${base}/graph${first}`, icon: "graph", on: at("/graph") },
          // The project's file versions: who changed what, and restore (owner, 13 Dec 2026: "Versions", was History).
          { name: $t("components.nav-model.history"), href: `${base}/history${first}`, icon: "history", on: at("/history") },
          { name: $t("components.nav-model.projectSettings"), href: `${base}/settings${first}`, icon: "settings", on: at("/settings") },
        ],
      },
    ],
  });
}

/** `hosted`: the hosted edition, which has Billing (a community install has Usage only, as the user menu shows).
 *  `params`: the page's query, to tell the In and Out doors on Settings' address from Settings itself. */
export function accountNav(pathname: string, tenant: string, counts: { inbox?: number; hosted?: boolean; params?: URLSearchParams; accountWide?: boolean; manages?: boolean } = {}): Nav {
  const first = tenant !== "default" ? `?tenant=${tenant}` : "";
  const amp = tenant !== "default" ? `&tenant=${tenant}` : "";
  const at = (p: string) => pathname === `/dashboard${p}` || pathname.startsWith(`/dashboard${p}/`);
  // Which Settings part this is: a repeated ?tab= is none, as the page reads it.
  const tabs = counts.params?.getAll("tab") ?? [];
  const settingsTab = pathname === "/dashboard/settings" && tabs.length === 1 ? tabs[0] : null;
  const settingsDoor = (tab: string) => `/dashboard/settings?tab=${tab}${amp}`;
  // The shared kinds' pages: the list (/library) and one file (/library/edit),
  // each by ?kind=; a repeated kind is none, as the page reads it.
  const kinds = counts.params?.getAll("kind") ?? [];
  // The list page shows Skills for a missing, unknown or repeated kind; the
  // file page refuses those, so it lights nothing.
  const listed = (kindsAt("account") as readonly string[]).includes(kinds[0] ?? "") && kinds.length === 1 ? kinds[0]! : null;
  const libKind = pathname === "/dashboard/library" ? (listed ?? "skills") : pathname === "/dashboard/library/edit" ? listed : null;
  const lib = (k: string) => `/dashboard/library?kind=${k}${amp}`;
  const libOn = (k: string) => libKind === k;
  // The team's In/Out doors read from every project's files: under library/,
  // as State is, so no project named "connections" loses its address.
  const tconnTab = pathname === "/dashboard/library/connections" ? connectionsTab(counts.params?.getAll("tab").length === 1 ? counts.params.get("tab") : null) : null;
  const tconn = (tab: ConnectionTab) => `/dashboard/library/connections?tab=${tab}${amp}`;
  return withCurrent({
    sections: [
      {
        items: [
          { name: $t("components.nav-model.workspace"), href: `/dashboard${first}`, icon: "workspaces", on: pathname === "/dashboard" },
          { name: $t("components.nav-model.inbox"), href: `/dashboard/inbox${first}`, icon: "inbox", on: at("/inbox"), badge: counts.inbox || undefined },
        ],
      },
      // Owner, 13 Dec 2026: what happened across every project, a door each, no tabs.
      {
        title: $t("components.nav-model.sectionMonitor"),
        items: [
          { name: $t("components.nav-model.issues"), href: `/dashboard/issues${first}`, icon: "issues", on: at("/issues") },
          { name: $t("components.nav-model.runs"), href: `/dashboard/runs${first}`, icon: "runs", on: at("/runs") },
          { name: $t("components.nav-model.observe"), href: `/dashboard/observe${first}`, icon: "observe", on: at("/observe") },
          // The whole account's calls: not offered to a member limited to some projects (FOL-650).
          ...(counts.accountWide === false ? [] : [{ name: $t("components.nav-model.diagnostics"), href: `/dashboard/diagnostics${first}`, icon: "observe" as const, on: at("/diagnostics") }]),
        ],
      },
      // The team's shared kinds, a door each (owner, 4 Dec 2026): no Library
      // page with tabs. Every project reads them. Owner, 13 Dec 2026: one
      // "Shared library" section; memory and state belong to a project, so
      // the team's Memory and State pages are no longer in the menu (their
      // addresses still open: /dashboard/library?kind=memory, /dashboard/library/state).
      {
        title: $t("components.nav-model.sectionSharedLibrary"),
        items: [
          { name: $t("components.nav-model.tools"), href: lib("tools"), icon: "tools", on: libOn("tools") },
          { name: $t("components.nav-model.skills"), href: lib("skills"), icon: "skills", on: libOn("skills") },
          { name: $t("components.nav-model.hooks"), href: lib("hooks"), icon: "hooks", on: libOn("hooks") },
          { name: $t("components.nav-model.knowledge"), href: lib("knowledge"), icon: "knowledge", on: libOn("knowledge") },
        ],
      },
      // Every project's storage/ in one view: not part of the shared library, a line of its own.
      {
        items: [{ name: $t("components.nav-model.storage"), href: `/dashboard/storage${first}`, icon: "storage", on: at("/storage") }],
      },
      // The team's ways in and out (owner, 4 Dec 2026), as a project's are:
      // each a door of its own, on its old Settings address.
      {
        title: $t("components.nav-model.sectionIn"),
        items: [
          { name: $t("components.nav-model.apiKeys"), href: settingsDoor("api"), icon: "keys", on: settingsTab === "api" },
          // MCP setup lives on Connected apps (owner, 10 Dec 2026): "MCP" beside
          // Out's "MCP servers" sent people connecting Cursor to the wrong page.
          // The old ?tab=mcp address opens the same page.
          { name: $t("components.nav-model.connectedApps"), href: settingsDoor("apps"), icon: "apps", on: settingsTab === "apps" || settingsTab === "mcp" },
          // The shared addresses: REST, MCP, the run socket and the model API. A flow's own are in its project.
          { name: $t("components.nav-model.apiEndpoints"), href: tconn("in"), icon: "waysIn", on: tconnTab === "in" },
        ],
      },
      // Webhook subscriptions are an admin's over every project (as /v1/webhooks
      // refuses anyone else): no Webhooks door for someone who could only read
      // a refusal. The doors read from the files are every member's.
      {
        title: $t("components.nav-model.sectionOut"),
        items: [
          ...(counts.accountWide === false || counts.manages === false ? [] : [{ name: $t("components.nav-model.eventSubscriptions"), href: settingsDoor("subscriptions"), icon: "outbound" as const, on: settingsTab === "subscriptions" }]),
          { name: $t("components.nav-model.mcpServers"), href: tconn("mcp"), icon: "servers" as const, on: tconnTab === "mcp" },
          { name: $t("components.nav-model.remoteAgents"), href: tconn("remotes"), icon: "remotes" as const, on: tconnTab === "remotes" },
          { name: $t("components.nav-model.apisServices"), href: tconn("services"), icon: "services" as const, on: tconnTab === "services" },
        ],
      },
      // Usage, Billing and Settings are in the sidebar too (30 Nov 2026, UX
      // audit): a new user looks here for them first. The user menu keeps
      // its own links to the same pages.
      {
        title: $t("components.nav-model.sectionTeam"),
        items: [
          { name: $t("components.nav-model.usage"), href: `/dashboard/usage${first}`, icon: "usage", on: at("/usage") || at("/limits") },
          ...(counts.hosted ? [{ name: $t("components.nav-model.billing"), href: `/dashboard/billing${first}`, icon: "billing" as const, on: at("/billing") || at("/wallet") }] : []),
          { name: $t("components.nav-model.files"), href: `/dashboard/library/files${first}`, icon: "files", on: at("/library/files") },
          { name: $t("components.nav-model.graph"), href: `/dashboard/graph${first}`, icon: "graph", on: at("/graph") },
          { name: $t("components.nav-model.teamSettings"), href: `/dashboard/settings${first}`, icon: "settings", on: at("/settings") && !isDoorTab(settingsTab) },
        ],
      },
    ],
  });
}

/** A shared kind's page title, the same word as its sidebar door. */
export function libraryKindTitle(kind: LibraryKind): string {
  const titles: Record<LibraryKind, string> = {
    tools: $t("components.nav-model.tools"),
    hooks: $t("components.nav-model.hooks"),
    skills: $t("components.nav-model.skills"),
    knowledge: $t("components.nav-model.knowledge"),
    memory: $t("components.nav-model.memory"),
    scripts: $t("components.nav-model.scripts"),
  };
  return titles[kind];
}

/** Pages that are not in the sidebar but have a name for the bar. */
export function pageTitle(pathname: string): string | null {
  const seg = pathname.split("/")[2] ?? "";
  return (
    ({ docs: $t("components.nav-model.docs"), help: $t("components.nav-model.help"), welcome: $t("components.nav-model.getStarted"), "whats-new": $t("components.nav-model.whatSNew"), profile: $t("components.nav-model.profile"), connect: $t("components.nav-model.connect"), wallet: $t("components.nav-model.wallet"), limits: $t("components.nav-model.limits"), billing: $t("components.nav-model.billing") } as Record<string, string>)[seg] ?? null
  );
}

