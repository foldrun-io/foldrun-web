import { $t } from "@/i18n";
import type { PageTab } from "@foldrun/ui/react/page-tabs";

export const SETTINGS_TABS = ["general", "members", "policies", "models", "secrets", "security", "advanced"] as const;
export const DOOR_TABS = ["api", "mcp", "apps", "subscriptions"] as const;
type DoorTab = (typeof DOOR_TABS)[number];
type MainTab = (typeof SETTINGS_TABS)[number];
export type SettingsTab = MainTab | DoorTab;

export const isDoorTab = (tab: string | null): tab is DoorTab => (DOOR_TABS as readonly string[]).includes(tab ?? "");

export const LEGACY_TABS = {
  team: { tab: "members", anchor: "members" },
  git: { tab: "advanced", anchor: "git" },
  schedules: { tab: "advanced", anchor: "schedules" },
} as const;

export function legacyTab(value: string | null | undefined) {
  return value && Object.hasOwn(LEGACY_TABS, value) ? LEGACY_TABS[value as keyof typeof LEGACY_TABS] : null;
}

export function resolveSettingsTab(value: string | undefined, options: { team: boolean; oauthResult: boolean }): SettingsTab {
  const requested = legacyTab(value)?.tab ?? value;
  if (requested && isDoorTab(requested)) return requested;
  const tab = SETTINGS_TABS.find((key) => key === requested);
  if (tab === "members" && !options.team) return "general";
  return tab ?? (options.oauthResult ? "secrets" : "general");
}

const ROUTE = {
  backups: "/dashboard/settings/backups",
  audit: "/dashboard/settings/audit",
  profile: "/dashboard/profile",
} as const;

/** Old bookmarks and links from other parts of the dashboard. */
const SECTION_TAB: Record<string, SettingsTab | keyof typeof ROUTE> = {
  general: "general",
  account: "general",
  defaults: "general",
  timezone: "general",
  about: "general",
  team: "members",
  members: "members",
  policies: "policies",
  governance: "policies",
  budget: "policies",
  billing: "policies",
  guardrail: "policies",
  observability: "policies",
  evaluation: "policies",
  "agents-md": "policies",
  pause: "policies",
  "pause-runs": "policies",
  models: "models",
  provider: "models",
  "model-key": "models",
  "api-keys": "api",
  "using-a-key": "api",
  mcp: "mcp",
  "mcp-connections": "apps",
  api: "api",
  customers: "api",
  "webhook-subscriptions": "subscriptions",
  secrets: "secrets",
  connections: "secrets",
  "new-connection": "secrets",
  gateway: "secrets",
  "provider-check": "secrets",
  webhooks: "secrets",
  security: "security",
  advanced: "advanced",
  git: "advanced",
  schedules: "advanced",
  flags: "advanced",
  beta: "advanced",
  data: "advanced",
  close: "advanced",
  backups: "backups",
  audit: "audit",
  profile: "profile",
};

export function normalizeSettingsSection(section: string): string {
  const id = section.replace(/^part-/, "");
  return id === "team" ? "members" : id === "pause" ? "pause-runs" : id;
}

export function settingsSection(section: string) {
  section = normalizeSettingsSection(section);
  return Object.hasOwn(SECTION_TAB, section) ? SECTION_TAB[section] : undefined;
}

export function settingsHref(section: string, tenant = "default"): string {
  const tab = settingsSection(section);
  const query = new URLSearchParams();
  if (tenant !== "default") query.set("tenant", tenant);
  if (tab === "backups" || tab === "audit" || tab === "profile") {
    return `${ROUTE[tab]}${query.size ? `?${query}` : ""}`;
  }
  if (tab) query.set("tab", tab);
  const anchor = normalizeSettingsSection(section);
  return `/dashboard/settings${query.size ? `?${query}` : ""}${tab ? `#${anchor}` : ""}`;
}

export function settingsTabs(tenant: string, opts: { team: boolean; active: SettingsTab }): PageTab[] {
  const tab = (key: MainTab, label: string): PageTab => {
    const query = new URLSearchParams({ tab: key });
    if (tenant !== "default") query.set("tenant", tenant);
    return { label, href: `/dashboard/settings?${query}`, active: opts.active === key };
  };
  return [
    tab("general", $t("settings.tabs.general")),
    ...(opts.team ? [tab("members", $t("settings.tabs.team"))] : []),
    tab("policies", $t("settings.tabs.policies")),
    tab("models", $t("settings.tabs.models")),
    tab("secrets", $t("settings.tabs.secrets")),
    tab("security", $t("settings.tabs.security")),
    tab("advanced", $t("settings.tabs.advanced")),
  ];
}
