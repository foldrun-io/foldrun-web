import { freshenDashboardProject } from "@/server/fresh";
// Flow notifications (In/Out S1, FOL-786): what this project's flows sent
// out to tell a URL how a run went (`notify:`), each attempt, and Redeliver.
// Out, because foldrun starts the call. It was "Outgoing webhooks" under
// Triggers, a label the team's event subscriptions also wore; the two are now
// named for what they are (plan foldrun-infra docs/in-out-plan.md).

import { withLearnMore } from "@/components/learn-more";
import { $rich, $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import fs from "node:fs";
import { notFound } from "next/navigation";
import { Page, PageHeader, Panel } from "@foldrun/ui/react/page";
import { workspaceDir } from "@/lib/store";
import { requestLocale } from "@/server/locale";
import { WebhookDeliveries } from "../triggers/webhook-deliveries";
import { NewWebhookLink } from "../triggers/new-for-flow";

export const dynamic = "force-dynamic";

export default async function FlowNotificationsPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant: requestedTenant } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();
  const qs = tenant !== "default" ? `tenant=${encodeURIComponent(tenant)}&` : "";
  const teamSubscriptions = `/dashboard/settings?${qs}tab=subscriptions`;
  return (
    <Page>
      <PageHeader
        title={$t("components.nav-model.flowNotifications")}
        description={$rich("workspace.notifications-page.blurb", { link: (c) => <Link href={teamSubscriptions}>{c}</Link>, code: (c) => <code className="font-mono text-[13px]">{c}</code> })}
        className="mb-6"
        // A project's notify: webhook is one setting, edited where its test and
        // its inherited value are: the project settings page, #observability.
        actions={<NewWebhookLink href={`/dashboard/${workspace}/settings?${qs}tab=policies&add=webhook#observability`} />}
      />
      <Panel
        id="deliveries"
        title={$t("workspace.triggers-page.outboundWebhookDeliveries")}
        description={withLearnMore($rich("workspace.triggers-page.everyNotificationThisTermSNotify", { code: (chunks) => <code className="font-mono text-[13px]">{chunks}</code> }), "notifications#webhook-deliveries-retries-and-redelivery")}
        bodyClassName="p-0 border-0 bg-transparent overflow-visible"
      >
        <WebhookDeliveries workspace={workspace} tenant={tenant} />
      </Panel>
    </Page>
  );
}
