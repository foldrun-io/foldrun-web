import { PageTabs } from "@foldrun/ui/react/page-tabs";
import { $t } from "@/i18n";
import { triggersHref } from "@/components/nav-model";

export function FlowsTabs({ workspace, tenant, triggers = false }: { workspace: string; tenant: string; triggers?: boolean }) {
  const base = `/dashboard/${workspace}/flows`;
  return <PageTabs tabs={[
    { label: $t("workspace.flows-page.flows"), href: tenant === "default" ? base : `${base}?tenant=${encodeURIComponent(tenant)}`, active: !triggers },
    { label: $t("workspace.triggers-page.triggers"), href: triggersHref(workspace, tenant), active: triggers },
  ]} />;
}
