"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@foldrun/ui/react/button";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { usePrompt } from "@foldrun/ui/react/prompt";
import { Toast } from "@foldrun/ui/react/toast";
import { $t } from "@/i18n";
import { teamShelfPath } from "./team-shelf-path";
import { useCan, useAccountWide } from "./role";

export function useRenamePath(tenant: string) {
  const [confirm, dialog] = useConfirm();
  async function requestRename(endpoint: string, from: string, to: string) {
    const send = async (dryRun: boolean) => {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ from, to, dryRun }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? String(res.status));
      return body as { changed?: string[]; moves: { from: string; to: string }[] };
    };
    const preview = await send(true);
    const paths = preview.changed ?? preview.moves.map((m) => m.from + " → " + m.to);
    if (
      !(await confirm({
        title: $t("components.rename-path.preview"),
        body: (
          <ul>
            {paths.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ),
        confirmLabel: $t("components.file-tree.rename"),
        destructive: false,
      }))
    )
      return false;
    await send(false);
    return true;
  }
  return { requestRename, dialog };
}

export function PathRename({
  workspace,
  tenant,
  path,
  shelf,
  storage,
  returnTo,
}: {
  workspace: string;
  tenant: string;
  path: string;
  shelf?: string;
  storage?: boolean;
  returnTo?: string;
}) {
  const mayWrite = useCan(shelf ? "instructions:write" : "project:write");
  const accountWide = useAccountWide();
  const router = useRouter();
  const [ask, prompt] = usePrompt();
  const { requestRename, dialog } = useRenamePath(tenant);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!mayWrite || (shelf && !accountWide)) return null;
  const rename = async () => {
    setBusy(true);
    try {
      const parts = path.split("/");
      const value = await ask({
        title: $t("components.file-tree.rename"),
        fields: [{ name: "name", label: $t("components.rename-path.name"), initial: parts.pop() }],
        submit: $t("components.rename-path.preview"),
      });
      if (!value?.name) return;
      const to = [...parts, value.name].join("/");
      if (to === path) return;
      const renamed = shelf
        ? await requestRename(teamShelfPath(shelf), path, to)
        : storage
          ? await requestRename(`/v1/projects/${workspace}/storage`, path, to)
          : await requestRename(`/v1/projects/${workspace}/source`, path, to);
      if (renamed) {
        if (returnTo) router.push(returnTo);
        router.refresh();
      }
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="ghost" size="sm" disabled={busy} onClick={rename}>
        {$t("components.file-tree.rename")}
      </Button>
      {prompt}
      {dialog}
      {error && <Toast onDone={() => setError("")}>{error}</Toast>}
    </>
  );
}
