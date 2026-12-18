import { notFound } from "next/navigation";
import Link from "@foldrun/ui/react/link";
import { Callout, Page, PageHeader } from "@foldrun/ui/react/page";
import { $rich, $t } from "@/i18n";
import { can } from "@/platform/permissions";
import { scopeAllows } from "@/platform/scope";
import { listOAuthClients } from "@/platform/oauth-clients";
import { connectionStatus } from "@/platform/oauth-connections";
import { listSecrets } from "@/lib/secrets";
import { listWorkspaces } from "@/lib/store";
import { healthKey, secretHealth } from "@/lib/secret-health";
import { viewerRole, viewerScope } from "@/server/users";
import { requestLocale } from "@/server/locale";
import { OAuthToolReturn } from "@/components/oauth-tool-return";
import { isConnectionDraftId, oauthConnectionsHref } from "@/shared/oauth-connection-location";
import { Connections } from "../../settings/connections";

export const dynamic = "force-dynamic";

export default async function OAuthConnectionsPage({ searchParams }: {
  searchParams: Promise<{ tenant?: string; project?: string; flow?: string; connected?: string; connect_error?: string }>;
}) {
  await requestLocale();
  const { tenant = "default", project, flow, connected, connect_error } = await searchParams;
  const [scope, role] = await Promise.all([viewerScope(), viewerRole()]);
  const projects = listWorkspaces(tenant).map((w) => w.name).filter((name) => scopeAllows(scope, name));
  if (project !== undefined && !projects.includes(project)) notFound();
  const title = $t("components.nav-model.secretsConnections");
  const description = $t("settings.connections.aCredentialAgentsUseByNameText");
  if (!project && scope !== null) {
    return (
      <Page>
        <PageHeader title={title} description={description} />
        <ul className="space-y-2">
          {projects.map((name) => <li key={name}><Link href={oauthConnectionsHref(tenant, name)}>{name}</Link></li>)}
        </ul>
      </Page>
    );
  }
  const editable = role === null || can(role, "secrets:write");
  const [health, apps, grants] = await Promise.all([secretHealth(tenant), listOAuthClients(tenant), connectionStatus(tenant)]);
  const secrets = listSecrets(tenant, project).filter((s) => scope === null || s.scope === "workspace")
    .map((s) => ({ ...s, health: health[healthKey(s.name, s.scope, project)] ?? null }));
  const connections = grants.filter((grant) => scope === null || (grant.workspace !== undefined && scopeAllows(scope, grant.workspace)));
  const draft = isConnectionDraftId(flow) ? flow : undefined;
  const confirmed = connected && secrets.some((s) => s.name === connected && s.scope === (project ? "workspace" : "account"))
    && connections.some((grant) => grant.name === connected && grant.workspace === project) ? connected : undefined;
  return (
    <Page>
      <PageHeader title={title} description={description} />
      {draft && <OAuthToolReturn tenant={tenant} workspace={project} flow={draft} connected={confirmed} />}
      {confirmed && <Callout role="status" tone="success" title={$t("settings.page.connected")}>
        {$rich("settings.page.theCredentialLandedInTheSecret", { connected: confirmed, code: (chunks) => <code className="font-mono">{chunks}</code> })}
      </Callout>}
      {connect_error && <Callout role="alert" tone="danger" title={$t("settings.page.connectFailed")}>{connect_error}</Callout>}
      <Connections tenant={tenant} workspace={project} secrets={secrets} clients={apps} connections={connections}
        heading={false} editable={editable} canSaveApp={scope === null && editable} connectionFlow={draft ?? "dashboard"}
        callbackUrl={process.env.FOLDRUN_OAUTH_CALLBACK_URL ?? null}
        limitTo={!project && editable ? projects : undefined} />
    </Page>
  );
}
