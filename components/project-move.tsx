"use client";

import { useEffect, useRef, useState } from "react";
import Link from "@foldrun/ui/react/link";
import { Button } from "@foldrun/ui/react/button";
import { Callout, Field, SettingsCard } from "@foldrun/ui/react/page";
import { Select } from "@foldrun/ui/react/select";
import { Combobox } from "@foldrun/ui/react/combobox";
import { MoveDecision, MoveState, moveRequest } from "@/components/project-move-decision";
import { LocalTime } from "@/components/local-time";
import type { moveReceipt } from "@/server/project-move-offers";
import { $el, $rich, $t } from "@/i18n";
import type { ProjectMovePreview } from "@/server/project-move";

interface Organization { id: string; name: string }

export function ProjectMove({ tenant, workspace, userId, offersEnabled, initialOffer }: {
  tenant: string; workspace: string; userId: string; offersEnabled: boolean; initialOffer?: ReturnType<typeof moveReceipt>;
}) {
  const [offer, setOffer] = useState(initialOffer);
  const cancellable = offer && ["requested", "awaiting_name_confirmation", "accepted"].includes(offer.status);
  const active = cancellable || offer?.status === "moving" || offer?.status === "moved";
  const [organizations, setOrganizations] = useState<Organization[] | null>(null);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<ProjectMovePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"preview" | "send" | null>(null);
  const sendKey = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/move/targets?q=`, {
          headers: { "x-foldrun-account": tenant, "x-foldrun-as": userId }, signal: controller.signal,
        });
        if (!res.ok) throw new Error();
        const result = await res.json() as { organizations: Organization[] };
        if (!controller.signal.aborted) setOrganizations(result.organizations);
      } catch {
        if (!controller.signal.aborted) setError("preview");
      }
    })();
    return () => controller.abort();
  }, [tenant, workspace, userId]);

  const offerId = offer?.id;
  const polling = Boolean(cancellable || offer?.status === "moving");
  useEffect(() => {
    if (!offerId || !polling) return;
    let current = true;
    const timer = setInterval(() => {
      void moveRequest<ReturnType<typeof moveReceipt>>(
        `/v1/organization/project-moves/${encodeURIComponent(offerId)}`, tenant, userId,
      ).then((receipt) => { if (current) setOffer(receipt); }).catch(() => {});
    }, 5_000);
    return () => { current = false; clearInterval(timer); };
  }, [offerId, polling, tenant, userId]);

  async function loadPreview() {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/move`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-account": tenant, "x-foldrun-as": userId },
        body: JSON.stringify({ to: { organizationId: target }, preview: true }),
      });
      if (!res.ok) throw new Error();
      setPreview(await res.json() as ProjectMovePreview);
    } catch {
      setError("preview");
    } finally {
      setBusy(false);
    }
  }

  function choose(id: string) {
    sendKey.current = null;
    setTarget(id);
    setPreview(null);
    setError(null);
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const to = target.includes("@") ? { ownerEmail: target.trim() } : { organizationId: target.trim() };
      sendKey.current ??= crypto.randomUUID();
      const receipt = await moveRequest<{ id: string; status: "requested"; expiresAt: string }>(
        `/v1/projects/${encodeURIComponent(workspace)}/move`, tenant, userId, { to }, sendKey.current,
      );
      sendKey.current = null;
      setOffer({ ...receipt, project: workspace, direction: "outgoing" });
    } catch {
      setError("send");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard title={$t("workspace.project-move.title")} description={$t("workspace.project-move.description")}>
      {offer && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <MoveState offer={offer} />
          <Link className="text-sm underline" href={`/dashboard/inbox?move=${encodeURIComponent(offer.id)}`}>
            {$t("workspace.project-move.viewOffer")}
          </Link>
          {(offer.status === "requested" || offer.status === "awaiting_name_confirmation") && <span className="text-sm text-fg-muted">
            {$rich("workspace.project-move.offerExpiry", { time: $el(<LocalTime iso={offer.expiresAt} />) })}
          </span>}
          {offersEnabled && cancellable && <MoveDecision tenant={tenant} userId={userId} offer={offer} action="cancel"
            onDone={(status) => setOffer({ ...offer, status })} />}
        </div>
      )}
      {offersEnabled || organizations?.length ? (
        <div className="flex flex-wrap items-end gap-3">
          <Field label={$t("workspace.project-move.target")} htmlFor="project-move-target">
            {offersEnabled ? (
              <Combobox id="project-move-target" value={target} onChange={(event) => choose(event.target.value)}
                options={organizations?.map(({ id }) => id) ?? []} disabled={busy} openOnFocus
                spellCheck={false} placeholder={$t("workspace.project-move.destination")}
                optionLabel={(id) => {
                  const organization = organizations?.find((org) => org.id === id);
                  return organization && organization.name !== id ? `${organization.name} (${id})` : id;
                }}
                optionMatches={(id, query) => {
                  const name = organizations?.find((org) => org.id === id)?.name ?? id;
                  return id.toLowerCase().includes(query) || name.toLowerCase().includes(query);
                }}
              />
            ) : (
              <Select id="project-move-target" value={target} onValueChange={choose}
                disabled={busy} placeholder={$t("workspace.project-move.choose")} searchable>
                {organizations?.map(({ id, name }) => <option key={id} value={id}>{name === id ? name : `${name} (${id})`}</option>)}
              </Select>
            )}
          </Field>
          <Button disabled={!organizations?.some(({ id }) => id === target) || busy} onClick={() => void loadPreview()}>
            {busy ? $t("workspace.project-move.loading") : $t("workspace.project-move.preview")}
          </Button>
          {offersEnabled && !active && <Button disabled={!target.trim() || busy} onClick={() => void send()}>
            {$t("workspace.project-move.send")}
          </Button>}
        </div>
      ) : organizations && <p className="text-sm text-fg-muted">{$t("workspace.project-move.noTargets")}</p>}
      {error && <Callout tone="danger">{error === "send" ? $t("workspace.project-move.sendError") : $t("workspace.project-move.error")}</Callout>}
      <div aria-live="polite">{preview && <ProjectMoveResult preview={preview} />}</div>
    </SettingsCard>
  );
}

export function ProjectMoveResult({ preview }: {
  preview: Pick<ProjectMovePreview, "impact" | "blockers"> & Partial<Pick<ProjectMovePreview, "capacity">>;
}) {
  const { projects, storage } = preview.capacity ?? {};
  const groups = [
    { disposition: "moves", title: $t("workspace.project-move.moves") },
    { disposition: "stays", title: $t("workspace.project-move.stays") },
    { disposition: "revoked", title: $t("workspace.project-move.revoked") },
    { disposition: "reconnect", title: $t("workspace.project-move.reconnect") },
  ];
  return (
    <div className="mt-4 space-y-3 text-sm">
      {groups.map(({ disposition, title }) => {
        const items = preview.impact.filter((item) => item.disposition === disposition);
        if (!items.length) return null;
        return (
          <div key={disposition}>
            <h3 className="font-medium">{title}</h3>
            <p className="text-fg-muted">{items.map(({ kind, count, names }) => {
              const label = itemLabel(kind);
              const summary = count ? $t("workspace.project-move.itemCount", { label, count }) : label;
              return names?.length ? `${summary} (${names.join(", ")})` : summary;
            }).join(" · ")}</p>
          </div>
        );
      })}
      <div>
        <h3 className="font-medium">{$t("workspace.project-move.blockers")}</h3>
        <p className="text-fg-muted">{preview.blockers.length ? preview.blockers.map(({ code, count }) =>
          $t("workspace.project-move.itemCount", { label: blockerLabel(code), count })).join(" · ")
          : $t("workspace.project-move.noBlockers")}</p>
      </div>
      {projects && storage && <div>
        <h3 className="font-medium">{$t("workspace.project-move.capacity")}</h3>
        <p className="text-fg-muted">{projects.limit === null
          ? $t("workspace.project-move.projectUnlimited")
          : $t("workspace.project-move.projectLimit", { used: projects.used, limit: projects.limit })}</p>
        {!projects.fits && <p>{$t("workspace.project-move.projectFull")}</p>}
        {!projects.nameAvailable && <p>{$t("workspace.project-move.nameTaken")}</p>}
        <p className="text-fg-muted">{storage.projectedBytes === null
          ? $t("workspace.project-move.storageUnknown")
          : storage.includedBytes === null
            ? $t("workspace.project-move.storageProjected", { projected: storage.projectedBytes })
            : $t("workspace.project-move.storageAllowance", { projected: storage.projectedBytes, included: storage.includedBytes })}</p>
        {storage.withinAllowance === false && <p>{$t("workspace.project-move.storageOverage")}</p>}
      </div>}
    </div>
  );
}

function itemLabel(key: string) {
  switch (key) {
    case "a2a_tasks": return $t("workspace.project-move.itemA2ATasks");
    case "assistant_history": return $t("workspace.project-move.itemAssistantHistory");
    case "assistant_jobs": return $t("workspace.project-move.itemAssistantJobs");
    case "notification_preferences": return $t("workspace.project-move.itemNotificationPreferences");
    case "extract_jobs": return $t("workspace.project-move.itemExtractJobs");
    case "trigger_state": return $t("workspace.project-move.itemTriggerState");
    case "billing_history": return $t("workspace.project-move.itemBillingHistory");
    case "queue": return $t("workspace.project-move.itemQueue");
    case "record_routing": return $t("workspace.project-move.itemRecordRouting");
    case "billing_holds": return $t("workspace.project-move.itemBillingHolds");
    case "restore_requests": return $t("workspace.project-move.itemRestoreRequests");
    case "revision_journal": return $t("workspace.project-move.itemRevisionJournal");
    case "runs": return $t("workspace.project-move.itemRuns");
    case "run_events": return $t("workspace.project-move.itemRunEvents");
    case "run_executions": return $t("workspace.project-move.itemRunExecutions");
    case "imported_record_archives": return $t("workspace.project-move.itemImportedRecordArchives");
    case "start_claims": return $t("workspace.project-move.itemStartClaims");
    case "service_accounts": return $t("workspace.project-move.itemServiceAccounts");
    case "session_messages": return $t("workspace.project-move.itemSessionMessages");
    case "session_turns": return $t("workspace.project-move.itemSessionTurns");
    case "sessions": return $t("workspace.project-move.itemSessions");
    case "session_trust": return $t("workspace.project-move.itemSessionTrust");
    case "shared_session": return $t("workspace.project-move.itemSharedSession");
    case "shared_grants": return $t("workspace.project-move.itemSharedGrants");
    case "shared_turns": return $t("workspace.project-move.itemSharedTurns");
    case "public_links": return $t("workspace.project-move.itemPublicLinks");
    case "execution_cache": return $t("workspace.project-move.itemExecutionCache");
    case "trigger_history": return $t("workspace.project-move.itemTriggerHistory");
    case "notify_history": return $t("workspace.project-move.itemNotifyHistory");
    case "notify_health": return $t("workspace.project-move.itemNotifyHealth");
    case "subscription_history": return $t("workspace.project-move.itemSubscriptionHistory");
    case "revision_heads": return $t("workspace.project-move.itemRevisionHeads");
    case "revision_receipts": return $t("workspace.project-move.itemRevisionReceipts");
    case "captured_calls": return $t("workspace.project-move.itemCapturedCalls");
    case "deploy_receipt": return $t("workspace.project-move.itemDeployReceipt");
    case "eval_history": return $t("workspace.project-move.itemEvalHistory");
    case "inbound_ids": return $t("workspace.project-move.itemInboundIds");
    case "source_revisions": return $t("workspace.project-move.itemSourceRevisions");
    case "state_checkpoints": return $t("workspace.project-move.itemStateCheckpoints");
    case "run_checkpoints": return $t("workspace.project-move.itemRunCheckpoints");
    case "run_artifacts": return $t("workspace.project-move.itemRunArtifacts");
    case "snapshots": return $t("workspace.project-move.itemSnapshots");
    case "upload_tickets": return $t("workspace.project-move.itemUploadTickets");
    case "oauth_connections": return $t("workspace.project-move.itemOauthConnections");
    case "member_grants": return $t("workspace.project-move.itemMemberGrants");
    case "scoped_invites": return $t("workspace.project-move.itemScopedInvites");
    case "subscription_filters": return $t("workspace.project-move.itemSubscriptionFilters");
    case "avatar": return $t("workspace.project-move.itemAvatar");
    case "model_usage": return $t("workspace.project-move.itemModelUsage");
    case "audit_history": return $t("workspace.project-move.itemAuditHistory");
    case "api_keys": return $t("workspace.project-move.itemApiKeys");
    case "api_key_grants": return $t("workspace.project-move.itemApiKeyGrants");
    case "a2a_keys": return $t("workspace.project-move.itemA2AKeys");
    case "source": return $t("workspace.project-move.itemSource");
    case "state": return $t("workspace.project-move.itemState");
    case "memory": return $t("workspace.project-move.itemMemory");
    case "assets": return $t("workspace.project-move.itemAssets");
    case "skill_publications": return $t("workspace.project-move.itemSkillPublications");
    case "repo_link": return $t("workspace.project-move.itemRepoLink");
    case "project_history": return $t("workspace.project-move.itemProjectHistory");
    case "schedules": return $t("workspace.project-move.itemSchedules");
    case "trigger_definitions": return $t("workspace.project-move.itemTriggerDefinitions");
    case "email_callbacks": return $t("workspace.project-move.itemEmailCallbacks");
    case "inbound_endpoints": return $t("workspace.project-move.itemInboundEndpoints");
    case "a2a_publications": return $t("workspace.project-move.itemA2APublications");
    case "storage_paths": return $t("workspace.project-move.itemStoragePaths");
    case "storage_objects": return $t("workspace.project-move.itemStorageObjects");
    case "vault_secrets": return $t("workspace.project-move.itemVaultSecrets");
    case "secret_grants": return $t("workspace.project-move.itemSecretGrants");
    case "inherited_secrets": return $t("workspace.project-move.itemInheritedSecrets");
    case "unresolved_secrets": return $t("workspace.project-move.itemUnresolvedSecrets");
    case "organization_memory": return $t("workspace.project-move.itemOrganizationMemory");
    case "organization_keys": return $t("workspace.project-move.itemOrganizationKeys");
    case "organization_connections": return $t("workspace.project-move.itemOrganizationConnections");
    case "login_sessions": return $t("workspace.project-move.itemLoginSessions");
    case "organization_backups": return $t("workspace.project-move.itemOrganizationBackups");
    case "organization_skill_publications": return $t("workspace.project-move.itemOrganizationSkillPublications");
    case "revision_manifests": return $t("workspace.project-move.itemRevisionManifests");
    case "revision_blobs": return $t("workspace.project-move.revisionBlobs");
    case "pause_state": return $t("workspace.project-move.pauseState");
    case "socket_clients": return $t("workspace.project-move.socketClients");
    case "session_bindings": return $t("workspace.project-move.sessionBindings");
    case "message_claims": return $t("workspace.project-move.messageClaims");
    case "org_repo_connections": return $t("workspace.project-move.repoConnections");
    case "gitlab_repo_hooks": return $t("workspace.project-move.gitlabHooks");
    case "organization_repos": return $t("workspace.project-move.organizationRepo");
    case "organization_repo_outbox": return $t("workspace.project-move.pendingRepoCommits");
    case "repo_push_jobs": return $t("workspace.project-move.pushDeploys");
    case "org_repo_deliveries": return $t("workspace.project-move.repoDeliveries");
    case "inherited_library": return $t("workspace.project-move.inheritedLibrary");
    case "dynamic_secret_references": return $t("workspace.project-move.dynamicSecretReferences");
    case "notify_config": return $t("workspace.project-move.notifyConfig");
    case "skills": return $t("workspace.project-move.skills");
    case "skill_versions": return $t("workspace.project-move.skillVersions");
    case "held_run_inputs": return $t("workspace.project-move.heldRunInputs");
    default: return $t("workspace.project-move.otherItem");
  }
}

function blockerLabel(key: string) {
  switch (key) {
    case "live_runs": return $t("workspace.project-move.blockerLiveRuns");
    case "shared_turns": return $t("workspace.project-move.blockerSharedTurns");
    case "pending_deliveries": return $t("workspace.project-move.blockerPendingDeliveries");
    case "unsettled_charges": return $t("workspace.project-move.blockerUnsettledCharges");
    case "unsupported_layout": return $t("workspace.project-move.blockerUnsupportedLayout");
    case "unclassified_records": return $t("workspace.project-move.blockerUnclassifiedRecords");
    case "active_work": return $t("workspace.project-move.blockerActiveWork");
    case "inventory_unavailable": return $t("workspace.project-move.blockerInventoryUnavailable");
    default: return $t("workspace.project-move.otherBlocker");
  }
}
