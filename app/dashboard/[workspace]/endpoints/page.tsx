import { freshenDashboardProject } from "@/server/fresh";
// Flow endpoints (In/Out S1, FOL-786; plan foldrun-infra docs/in-out-plan.md):
// every flow's own way in, in one place. A flow started by a webhook or an
// email, or published to outside agents over A2A, has an address of its own,
// a credential that opens only it, and checks at its door. This page is that
// address's one home: the list (address, token, checks), the deliveries that
// reached it, and the A2A flows with their keys. The shared addresses (REST,
// MCP, the run socket, the model API) are the team's API endpoints.

import { $rich, $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import fs from "node:fs";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Mail, Network, Webhook } from "lucide-react";
import { Page, PageHeader, EmptyState, Chip, Tag } from "@foldrun/ui/react/page";
import { PageTabs } from "@foldrun/ui/react/page-tabs";
import { TableCard, Table, THead, TBody, TR, TH, TD } from "@foldrun/ui/react/table";
import { workspaceDir, listFlows, type FlowInfo } from "@/lib/store";
import { webhookPath } from "@/lib/webhook";
import { CopyField } from "@/components/copy-field";
import { endpointsHref, endpointsTab } from "@/components/nav-model";
import { ENDPOINT_DOOR_LABEL, labelOf } from "@/components/value-labels";
import { installOrigin } from "@/server/auth-flows";
import { waysIn, type FlowEndpoint } from "@/server/connections";
import { requestBrand, requestLocale } from "@/server/locale";
import { viewerRole, viewerSeesTokens } from "@/server/users";
import { can } from "@/platform/permissions";
import { RotateHookButton } from "../../settings/rotate-hook";
import { DeliveriesSection } from "./deliveries";
import { A2aPanel } from "../triggers/a2a-panel";
import { NewForFlow, type FlowChoice } from "../triggers/new-for-flow";

export const dynamic = "force-dynamic";

const ICON: Record<FlowEndpoint["door"], React.ReactNode> = { webhook: <Webhook aria-hidden />, email: <Mail aria-hidden />, a2a: <Network aria-hidden /> };

export default async function FlowEndpointsPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string; tab?: string | string[] }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant: requestedTenant, tab: rawTab } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();
  const tab = endpointsTab(typeof rawTab === "string" ? rawTab : null);

  let flows: FlowInfo[] = [];
  try {
    flows = listFlows(tenant, workspace);
  } catch {
    /* a project whose flows cannot be listed shows no endpoints */
  }
  const reqHeaders = await headers();
  const host = reqHeaders.get("host");
  const hostOrigin = `${host && /^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https"}://${host ?? "localhost"}`;
  const brand = await requestBrand();
  const origin = installOrigin() ?? hostOrigin;
  const endpoints = waysIn(origin, tenant, [workspace], brand, { headers: reqHeaders }).projects[0]?.endpoints ?? [];
  // A token outlives a password reset: only someone who manages the project,
  // with a confirmed login, sees one (as project Settings did, FOL-320).
  const role = await viewerRole();
  const managesWorkspace = role === null || can(role, "project:manage");
  const seesHookUrls = managesWorkspace && (await viewerSeesTokens());
  const flowChoices: FlowChoice[] = flows.map((f) => ({ name: f.name, trigger: f.trigger ?? "manual", schedule: f.schedule, timezone: f.timezone, a2a: (f.a2a ?? null) as FlowChoice["a2a"] }));
  const amp = tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : "";
  const flowHref = (name: string) => `/dashboard/${workspace}/flows?flow=${encodeURIComponent(name)}${amp}`;
  const teamEndpoints = `/dashboard/library/connections?tab=in${amp}`;

  return (
    <Page>
      <PageHeader
        title={$t("components.nav-model.flowEndpoints")}
        description={$rich("workspace.endpoints-page.blurb", { link: (c) => <Link href={teamEndpoints}>{c}</Link> })}
        actions={tab === "a2a" ? <NewForFlow what="a2a" workspace={workspace} tenant={tenant} flows={flowChoices} /> : tab === "list" ? <NewForFlow what="trigger" workspace={workspace} tenant={tenant} flows={flowChoices} /> : undefined}
      />
      <PageTabs
        tabs={[
          { label: $t("workspace.endpoints-page.tabList"), href: endpointsHref(workspace, "list", tenant), active: tab === "list", badge: endpoints.length || undefined },
          { label: $t("workspace.endpoints-page.tabDeliveries"), href: endpointsHref(workspace, "deliveries", tenant), active: tab === "deliveries" },
          { label: $t("workspace.endpoints-page.tabA2a"), href: endpointsHref(workspace, "a2a", tenant), active: tab === "a2a" },
        ]}
      />

      {tab === "list" &&
        (endpoints.length === 0 ? (
          <EmptyState icon={<Webhook />} title={$t("workspace.endpoints-page.noneTitle")} description={$rich("workspace.endpoints-page.noneBody", { code: (c) => <code className="font-mono text-[13px]">{c}</code> })} />
        ) : (
          <TableCard>
            <Table className="min-w-[720px]">
              <THead>
                <TR>
                  <TH>{$t("workspace.endpoints-page.flow")}</TH>
                  <TH>{$t("workspace.endpoints-page.door")}</TH>
                  <TH>{$t("workspace.endpoints-page.address")}</TH>
                  <TH>{$t("workspace.endpoints-page.checks")}</TH>
                </TR>
              </THead>
              <TBody>
                {endpoints.map((e) => {
                  const type = labelOf(ENDPOINT_DOOR_LABEL, e.door);
                  const addressLabel = $t("components.copy-field.flowEndpoint", { type, flow: e.flow });
                  return (
                      <TR key={`${e.door}:${e.flow}`}>
                        <TD className="font-medium text-fg">
                          <span className="inline-flex items-center gap-2 [&>svg]:size-4 [&>svg]:text-fg-muted">
                            {ICON[e.door]}
                            <Link href={flowHref(e.flow)} className="hover:underline">{e.flow}</Link>
                          </span>
                        </TD>
                        <TD><Tag>{type}</Tag></TD>
                        <TD className="min-w-0">
                          {e.door === "a2a" ? (
                            <div className="space-y-1">
                              <CopyField label={addressLabel} value={e.url} className="w-full min-w-0" />
                              <p className="text-xs text-fg-muted">{e.published ? $t("workspace.endpoints-page.a2aPublished") : $t("workspace.endpoints-page.a2aNotPublished")}</p>
                            </div>
                          ) : seesHookUrls ? (
                            <div className="flex min-w-0 items-center gap-2">
                              <CopyField label={addressLabel} value={new URL(webhookPath(tenant, workspace, e.flow, e.door === "email" ? "email" : "webhook"), e.url).href} className="w-full min-w-0" />
                              <RotateHookButton workspace={workspace} flow={e.flow} tenant={tenant} />
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <CopyField label={addressLabel} value={e.url} className="w-full min-w-0" />
                              <p className="text-xs text-fg-muted">{$t("workspace.endpoints-page.tokenForManagers")}</p>
                            </div>
                          )}
                        </TD>
                        <TD>
                          <span className="flex flex-wrap gap-1">
                            {e.signature ? <Chip tone="good">{$t("workspace.endpoints-page.signature", { scheme: e.signature })}</Chip> : null}
                            {e.filter ? <Chip>{$t("workspace.endpoints-page.filter")}</Chip> : null}
                            {e.hooks.map((h) => <Chip key={h}>{$t("workspace.endpoints-page.hook", { name: h })}</Chip>)}
                            {e.startHooks.map((h) => <Chip key={`start:${h}`}>{$t("workspace.endpoints-page.startHook", { name: h })}</Chip>)}
                            {e.startHooksProblem ? <Chip tone="bad">{$t("workspace.endpoints-page.startHooksBroken")}</Chip> : null}
                            {e.door === "a2a" ? <Chip>{$t("workspace.endpoints-page.a2aKey")}</Chip> : null}
                            {!e.signature && !e.filter && !e.hooks.length && !e.startHooks.length && !e.startHooksProblem && e.door !== "a2a" ? <span className="text-sm text-fg-tertiary">{$t("workspace.endpoints-page.tokenOnly")}</span> : null}
                          </span>
                        </TD>
                      </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableCard>
        ))}

      {tab === "deliveries" && <DeliveriesSection workspace={workspace} tenant={tenant} flows={flows} />}

      {/* Outside agents (A2A, 1 Nov 2026): the flows this project serves
          over A2A, the keys that may call them, the newest tasks. */}
      {tab === "a2a" && <A2aPanel workspace={workspace} tenant={tenant} />}
    </Page>
  );
}
