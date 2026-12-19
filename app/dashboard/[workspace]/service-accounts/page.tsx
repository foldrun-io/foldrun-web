import { freshenDashboardProject } from "@/server/fresh";
// Service accounts (In/Out S2, FOL-787; plan foldrun-infra docs/in-out-plan.md):
// the project's own identities for partners' keys. A key made here belongs to
// the project, not to the person who made it, so it keeps working when that
// person leaves or changes their password. Today they are A2A keys: an outside
// agent calls this project's published flows with one. Only a person who
// manages the project sees this page's contents (the API says the same).

import { $rich, $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import fs from "node:fs";
import { notFound } from "next/navigation";
import { Bot } from "lucide-react";
import { EmptyState, Page, PageHeader } from "@foldrun/ui/react/page";
import { viewerRole, viewerSeesTokens } from "@/server/users";
import { can } from "@/platform/permissions";
import { workspaceDir, listFlows } from "@/lib/store";
import { endpointsHref } from "@/components/nav-model";
import { requestLocale } from "@/server/locale";
import { ServiceAccountsPanel } from "./panel";

export const dynamic = "force-dynamic";

export default async function ServiceAccountsPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant: requestedTenant } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();
  // Only someone who manages the project sees its accounts and the form (the API says the same).
  const role = await viewerRole();
  // No signed-in person (an install without sign-in) gets the same: the API refuses anyone but a person.
  // A support view sees it too: it may not manage (the API needs the person's own credential) (Codex r5).
  if (role === null || !can(role, "project:manage") || !(await viewerSeesTokens())) {
    return (
      <Page>
        <PageHeader title={$t("components.nav-model.serviceAccounts")} />
        <EmptyState icon={<Bot />} title={$t("workspace.service-accounts.managersOnlyTitle")} description={$t("workspace.service-accounts.managersOnlyBody")} />
      </Page>
    );
  }
  let published: string[] = [];
  try {
    published = listFlows(tenant, workspace).filter((f) => f.a2a?.publish).map((f) => f.name);
  } catch {
    /* a project whose flows cannot be listed has none to offer */
  }
  return (
    <Page>
      <PageHeader
        title={$t("components.nav-model.serviceAccounts")}
        description={$rich("workspace.service-accounts.blurb", { link: (c) => <Link href={endpointsHref(workspace, "a2a", tenant)}>{c}</Link> })}
      />
      <ServiceAccountsPanel workspace={workspace} tenant={tenant} published={published} />
    </Page>
  );
}
