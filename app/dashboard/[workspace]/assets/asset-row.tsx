"use client";

// What one asset row can do besides open: open in Files, move to the shared
// library, delete. The row menu and the detail drawer's "…" menu are the same
// menu, so both use `useAssetActions` and nothing differs between them.
//
// (Until Nov 2026 a row expanded in place into a raw file editor. Opening now
// happens in the detail drawer — components/asset-drawer.tsx — and the row is
// one link.)

import { PathRename } from "@/components/path-rename";
import { teamShelfPath } from "@/components/team-shelf-path";
import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ExternalLink, MoreHorizontal, Share2, Trash2 } from "lucide-react";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { useCan, needs } from "@/components/role";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@foldrun/ui/react/menu";
import type { AssetItem } from "@/components/asset-fields";

export function useAssetActions(item: Pick<AssetItem, "path" | "name" | "kind" | "account">, { workspace, tenant }: { workspace: string; tenant: string }) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const { path, name, kind, account = false } = item;
  // A shared item is the team's: instructions:write. Moving one to shared
  // writes the library, so it needs the same (7 Dec 2026).
  const mayWrite = useCan(account ? "instructions:write" : "project:write");
  const mayShare = useCan("instructions:write");
  // Account entries live in a different store; deleting routes through this
  // so the row itself doesn't care which scope it is.
  const writeUrl = account ? teamShelfPath(kind) : `/v1/projects/${workspace}/source`;

  // What the move is doing, or why it stopped — shown beside the control
  // that started it, not only while a pointer hovers.
  const [status, setStatus] = useState<{ text: string; failed?: boolean } | null>(null);
  const moving = status !== null && !status.failed;

  // Not a hook: a hook is a folder whose run.mjs must move with it.
  // `foldrun hook add --library`.
  // Nor state: the shared library holds no state; a run's state is its own project's.
  const canPromote = kind !== "hooks" && kind !== "state" && !account && Boolean(workspace);

  // Promote to the account scope. Without this, "this turned out to be useful
  // everywhere" means copying the file by hand and deleting the original.
  const promote = async (): Promise<boolean> => {
    if (!(await confirm({
      title: $t("workspace.assets-asset-row.moveToShared", { name: String(name) }),
      body: $t("workspace.assets-asset-row.everyWorkspaceInThisAccountWill"),
      confirmLabel: $t("workspace.assets-asset-row.move"),
      destructive: false,
    }))) return false;
    setStatus({ text: $t("workspace.assets-asset-row.moving") });
    try {
      // One call, on the server (5 Nov 2026): a skill or folder tool moves as
      // its whole folder and nothing is deleted until everything is copied.
      const res = await fetch(`/v1/projects/${workspace}/source/share`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ path }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `${res.status}`);
      }
      setStatus(null);
      router.refresh();
      return true;
    } catch (err) {
      setStatus({ text: err instanceof Error ? $t("workspace.assets-asset-row.couldNotMove", { message: String(err.message) }) : $t("workspace.assets-asset-row.couldNotMove2"), failed: true });
      return false;
    }
  };

  const remove = async (): Promise<boolean> => {
    const where = account ? $t("workspace.assets-asset-row.fromEveryWorkspaceInThisAccount") : "";
    if (!(await confirm({ title: $t("workspace.assets-asset-row.delete", { name: String(name), where: where ? ` ${where}` : "" }), confirmLabel: $t("workspace.assets-asset-row.delete2") }))) return false;
    // A folder is the unit — a skill's, and a folder tool's. Sending tool.md
    // alone was refused by the store ("delete the whole folder instead").
    const target = path.replace(/\/(SKILL|tool)\.md$/, "");
    const res = await fetch(writeUrl, {
      method: "DELETE",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      body: JSON.stringify({ path: target }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setStatus({ text: $t("workspace.assets-asset-row.couldNotDelete", { v0: String(data.error ?? res.status) }), failed: true });
      return false;
    }
    router.refresh();
    return true;
  };

  const editorHref = account
    ? `/dashboard/library/edit?kind=${kind}&path=${encodeURIComponent(path)}${tenant !== "default" ? `&tenant=${tenant}` : ""}`
    : `/dashboard/${workspace}/edit?path=${encodeURIComponent(path)}${tenant !== "default" ? `&tenant=${tenant}` : ""}`;

  return { confirm, confirmDialog, promote, remove, status, moving, canPromote, editorHref, mayWrite, mayShare };
}

/** The "…" menu: what a row can do besides open. */
export function AssetMenuItems({
  actions,
  onDone,
}: {
  actions: ReturnType<typeof useAssetActions>;
  /** After a move or delete took the item away. */
  onDone?: () => void;
}) {
  const { promote, remove, moving, canPromote, editorHref, mayWrite, mayShare } = actions;
  return (
    <>
      <MenuItem asChild>
        <Link href={editorHref}>
          <ExternalLink />{" "}{$t("workspace.assets-asset-row.openInFiles")}
        </Link>
      </MenuItem>
      {canPromote && (
        <Tooltip label={mayShare ? $t("workspace.assets-asset-row.moveToTheSharedLibraryUsable") : needs("instructions:write")} side="left">
          <span className="block">
            <MenuItem
              onSelect={() => void promote().then((ok) => ok && onDone?.())}
              disabled={moving || !mayShare}
            >
              <Share2 />{" "}{$t("workspace.assets-asset-row.moveToShared2")}
            </MenuItem>
          </span>
        </Tooltip>
      )}
      <MenuSeparator />
      <Tooltip label={mayWrite ? undefined : needs("project:write")} side="left">
        <span className="block">
          <MenuItem
            tone="danger"
            disabled={!mayWrite}
            onSelect={() => void remove().then((ok) => ok && onDone?.())}
          >
            <Trash2 />{" "}{$t("workspace.assets-asset-row.delete2")}
          </MenuItem>
        </span>
      </Tooltip>
    </>
  );
}

/** A row's own action: the menu, and what a move or delete is doing. */
export function AssetMenu({ item, workspace, tenant }: { item: Pick<AssetItem, "path" | "name" | "kind" | "account">; workspace: string; tenant: string }) {
  const actions = useAssetActions(item, { workspace, tenant });
  return (
    <span className="inline-flex items-center gap-2">
        {item.kind !== "state" && <PathRename workspace={workspace} tenant={tenant} shelf={item.account ? item.kind : undefined} path={item.path.replace(/\/(?:SKILL|tool|hook)\.md$/, "")} />}
      {actions.confirmDialog}
      {actions.status && (
        <Tooltip label={actions.status.text}>
          <span role="status" aria-live="polite" className={`max-w-48 truncate text-xs font-medium ${actions.status.failed ? "text-danger" : "text-fg-muted"}`}>
            {actions.status.text}
          </span>
        </Tooltip>
      )}
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={$t("workspace.assets-asset-row.moreFor", { name: String(item.name) })}>
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <AssetMenuItems actions={actions} />
        </MenuContent>
      </Menu>
    </span>
  );
}
