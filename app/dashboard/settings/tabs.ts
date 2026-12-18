// The account's Settings as tabs (UI refactor, Nov 2026). The page used to be
// one long column with a section list beside it, and links pointed into it
// by anchor — `/dashboard/settings#provider`. Each anchor now lives on one
// tab; `settingsHref("provider")` is the link to it, and SettingsAnchor sends
// an old `#provider` link (in a sent email, say) to its tab.
import { $t } from "@/i18n";
import type { PageTab } from "@foldrun/ui/react/page-tabs";

export type SettingsTab = "general" | "members" | "policies" | "models" | "api" | "mcp" | "apps" | "subscriptions" | "secrets" | "git" | "schedules" | "security";

/** The parts of Settings that are doors of their own in the team's sidebar
 *  (owner, 4 Dec 2026: In — API keys, MCP, Connected apps; Out — Webhooks).
 *  They keep their Settings address, so old links still land, but are not
 *  Settings tabs: each opens under its own heading. */
export const DOOR_TABS = ["api", "mcp", "apps", "subscriptions"] as const;
export const isDoorTab = (t: string | null | undefined): boolean => (DOOR_TABS as readonly string[]).includes(t ?? "");

/** Which tab each old section anchor is on. */
export const SECTION_TAB: Record<string, SettingsTab | "backups" | "audit"> = {
  account: "general",
  defaults: "general",
  timezone: "general",
  about: "general",
  flags: "general",
  data: "general",
  close: "general",
  members: "members",
  governance: "policies",
  guardrail: "policies",
  observability: "policies",
  evaluation: "policies",
  "agents-md": "policies",
  pause: "policies",
  provider: "models",
  "model-key": "models",
  "api-keys": "api",
  mcp: "mcp",
  "mcp-connections": "apps",
  api: "api",
  customers: "api",
  "webhook-subscriptions": "subscriptions",
  secrets: "secrets",
  git: "git",
  webhooks: "secrets",
  schedules: "schedules",
  security: "security",
  backups: "backups",
  audit: "audit",
};

const ROUTE: Record<"backups" | "audit", string> = {
  backups: "/dashboard/settings/backups",
  audit: "/dashboard/settings/audit",
};

/** The link to a section of the account's Settings: its tab, then its anchor. */
export function settingsHref(section: string, tenant = "default"): string {
  const tab = SECTION_TAB[section];
  const t = tenant !== "default" ? `tenant=${encodeURIComponent(tenant)}` : "";
  if (tab === "backups" || tab === "audit") return `${ROUTE[tab]}${t ? `?${t}` : ""}`;
  const q = [t, tab && tab !== "general" ? `tab=${tab}` : ""].filter(Boolean).join("&");
  return `/dashboard/settings${q ? `?${q}` : ""}${tab ? `#${section}` : ""}`;
}

/** The tabs over every account Settings page. `active` names the current one. */
export function settingsTabs(tenant: string, opts: { team: boolean; active: SettingsTab | "backups" | "audit" }): PageTab[] {
  const t = tenant !== "default" ? `tenant=${encodeURIComponent(tenant)}` : "";
  const tab = (key: SettingsTab, label: string): PageTab => {
    const q = [t, key !== "general" ? `tab=${key}` : ""].filter(Boolean).join("&");
    return { label, href: `/dashboard/settings${q ? `?${q}` : ""}`, active: opts.active === key };
  };
  return [
    tab("general", $t("settings.tabs.general")),
    ...(opts.team ? [tab("members", $t("settings.tabs.team"))] : []),
    tab("policies", $t("settings.tabs.policies")),
    tab("models", $t("settings.tabs.models")),
    tab("secrets", $t("settings.tabs.secrets")),
    tab("git", $t("settings.tabs.git")),
    tab("schedules", $t("settings.tabs.schedules")),
    tab("security", $t("settings.tabs.security")),
    { label: $t("settings.tabs.auditLog"), href: `${ROUTE.audit}${t ? `?${t}` : ""}`, active: opts.active === "audit" },
    { label: $t("settings.tabs.backups"), href: `${ROUTE.backups}${t ? `?${t}` : ""}`, active: opts.active === "backups" },
  ];
}

export const SETTINGS_TABS: SettingsTab[] = ["general", "members", "policies", "models", "api", "mcp", "apps", "subscriptions", "secrets", "git", "schedules", "security"];
