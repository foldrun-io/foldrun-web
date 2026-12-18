"use client";

// Rotate one flow's hook or inbox token (Flow endpoints). The page re-renders
// with the new derived address; whoever held the old one is out. A refused
// rotation says so: refreshing as if it worked left an old URL live.

import { $t } from "@/i18n";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonVariants } from "@foldrun/ui/react/button";
import { useConfirm } from "@foldrun/ui/react/confirm";

export function RotateHookButton({ workspace, flow, tenant = "default" }: { workspace: string; flow: string; tenant?: string }) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {confirmDialog}
      <button
        disabled={busy}
        onClick={async () => {
          if (!(await confirm({
            title: $t("settings.rotate-hook.rotateTheWebhookUrlFor", { workspace: String(workspace), flow: String(flow) }),
            body: $t("settings.rotate-hook.theCurrentUrlStopsWorkingImmediately"),
            confirmLabel: $t("settings.rotate-hook.rotate"),
          }))) return;
          setBusy(true);
          setError(null);
          try {
            const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/hooks/${encodeURIComponent(flow)}/rotate`, {
              method: "POST",
              headers: tenant !== "default" ? { "x-foldrun-organization": tenant } : {},
            });
            if (!res.ok) {
              const body = (await res.json().catch(() => null)) as { error?: string } | null;
              setError(body?.error ?? $t("settings.rotate-hook.unconfirmed"));
              return;
            }
            router.refresh();
          } catch {
            // No answer: the server may have rotated already, so a retry could rotate twice.
            setError($t("settings.rotate-hook.unconfirmed"));
          } finally {
            setBusy(false);
          }
        }}
        className={buttonVariants({ variant: "secondary" })}
      >
        {$t("settings.rotate-hook.rotate")}
      </button>
      {error ? <span role="alert" className="text-sm text-danger">{error}</span> : null}
    </>
  );
}
