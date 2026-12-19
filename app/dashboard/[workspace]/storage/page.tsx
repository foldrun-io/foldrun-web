import { freshenDashboardProject } from "@/server/fresh";
// A desk's storage, as a file browser: upload at the top, then every file
// with its size, age, origin and sharing, download and share on the row,
// and a preview of the file as itself. The account's Storage page shows
// the same rows for every desk; both read server/storage-browser.ts.

import { withLearnMore } from "@/components/learn-more";
import { $rich, $t } from "@/i18n";
import fs from "node:fs";
import { notFound } from "next/navigation";
import { workspaceDir } from "@/lib/store";
import { usedBytes, driverFor, fileStoreEnabled, listStorage } from "@/lib/storage";
import { nowMs } from "@/components/overview-model";
import { Page, PageHeader, EmptyState } from "@foldrun/ui/react/page";
import { HardDrive } from "lucide-react";
import { UploadZone, StorageUsage } from "./storage-tools";
import { FileBrowser } from "@/components/file-browser";
import { ShareList } from "@/components/share-list";
import { browserDesks, dashboardShareReader } from "@/server/storage-browser";
import { listShares, shareUrl, shareId, maskToken, readerSeesToken } from "@/platform/shares";
import { can } from "@/platform/permissions";
import { viewerRole, viewerSeesTokens } from "@/server/users";

import { requestLocale } from "@/server/locale";
export const dynamic = "force-dynamic";

export default async function WorkspaceFilesPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace: string }>;
  searchParams: Promise<{ tenant?: string }>;
}) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant: requestedTenant } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();

  if (!fileStoreEnabled()) {
    return (
      <Page>
        <PageHeader title={$t("workspace.storage-page.storage")} />
        <EmptyState
          icon={<HardDrive />}
          title={$t("workspace.storage-page.noFileStoreOnThisInstance")}
          description={<>{withLearnMore($rich("workspace.storage-page.thisInstanceRunsASingleTerm", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code> }), "storage-and-sharing")}</>}
        />
      </Page>
    );
  }
  const reader = await dashboardShareReader();
  const { desks, canShare } = await browserDesks(tenant, [workspace], reader);
  const count = listStorage(tenant, workspace).length;
  // Every link this desk has (live, expired and revoked), newest decided in
  // the list itself. Read here so the list and the browser's per-file pills
  // can never disagree; revoking still goes through the API.
  const role = await viewerRole();
  const canRevoke = role === null || can(role, "project:write");
  // A token is the link itself: only an admin or the link's maker is handed
  // it (and so a Copy button); everyone else sees the row, masked, and an
  // editor can still revoke it by id (30 Oct 2026) — the API's own rule.
  const shares = (await listShares(tenant, workspace)).map((s) => {
    const sees = readerSeesToken(s, reader);
    return {
      id: shareId(s.token),
      token: sees ? s.token : maskToken(s.token),
      path: s.path,
      createdAt: s.createdAt,
      createdBy: s.createdBy,
      expiresAt: s.expiresAt,
      revokedAt: s.revokedAt,
      // The public link from FOLDRUN_PUBLIC_URL, as the browser's pills and the
      // share API give it. shareUrl() throws with no public address; then the
      // row is listed and revocable but has nothing honest to copy.
      url: canShare && sees ? shareUrl(s.token) : null,
    };
  });

  const used = usedBytes(tenant, workspace);
  const quotaMb = Number(process.env.FOLDRUN_STORAGE_QUOTA_MB ?? 5120);
  const driver = driverFor(tenant, workspace).kind;

  return (
    <Page>
      <PageHeader
        title={$t("workspace.storage-page.storage")}
        description={<>{$rich("workspace.storage-page.whatYouUploadAndWhatS", { workspace: workspace, code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}</>}
        meta={<StorageUsage used={used} quotaMb={quotaMb} count={count} driver={driver} />}
        actions={<UploadZone workspace={workspace} tenant={tenant} maxMb={Number(process.env.FOLDRUN_STORAGE_MAX_MB ?? 512)} />}
      />
      <FileBrowser desks={desks} tenant={tenant} now={nowMs()} canShare={canShare} canOpenSecrets={canRevoke && (await viewerSeesTokens())} single />
      {(canShare || shares.length > 0) && (
        <ShareList rows={shares} workspace={workspace} tenant={tenant} now={nowMs()} canRevoke={canRevoke} />
      )}
    </Page>
  );
}
