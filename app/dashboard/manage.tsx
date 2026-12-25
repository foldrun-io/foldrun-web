"use client";

// Deleting a workspace. Creation is components/create.tsx.

import { $t } from "@/i18n";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@foldrun/ui/react/confirm";
import { useCan } from "@/components/role";
import type { Action } from "@/platform/permissions";

async function api(endpoint: string, tenant: string, method: string, body?: unknown) {
  const res = await fetch(endpoint, {
    method,
    headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? `${res.status}`);
  }
  return res.json();
}


export function DeleteButton({
  endpoint,
  tenant,
  body,
  confirmText,
  redirectTo,
  action = "project:write",
  variant = "link",
}: {
  endpoint: string;
  tenant: string;
  body?: Record<string, unknown>;
  confirmText: string;
  redirectTo?: string;
  /** "button" in a Danger zone card; "link" (quiet text) inside a row. */
  variant?: "link" | "button";
  /** The permission the DELETE asks for — a run's record is erased by
   *  project:manage, not by whoever may write. */
  action?: Action;
}) {
  const router = useRouter();
  // The dialog stays open until the item is gone: what refused the delete is
  // said in it, where the person is looking.
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const mayWrite = useCan(action);
  // Deleting is a write; a viewer gets no Delete link at all. Unlike Run,
  // this one is hidden rather than disabled: a greyed "Delete" beside every
  // row is noise on a page a viewer only reads.
  if (!mayWrite) return null;
  const answer = async (yes: boolean) => {
    if (busy) return;
    if (!yes) {
      setAsking(false);
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await api(endpoint, tenant, "DELETE", body);
      setAsking(false);
      if (redirectTo) router.push(redirectTo);
      else router.refresh();
    } catch (err) {
      setFailed($t("dashboard.manage.couldNotDelete", { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ConfirmDialog
        open={asking}
        options={{
          title: confirmText,
          body: failed ? <span role="alert" className="text-danger">{failed}</span> : undefined,
          confirmLabel: busy ? $t("dashboard.manage.deleting") : failed ? $t("dashboard.manage.tryAgain") : $t("dashboard.manage.delete"),
          cancelLabel: $t("dashboard.manage.cancel"),
        }}
        onResolve={(yes) => void answer(yes)}
      />
      <button
        type="button"
        onClick={() => {
          setFailed(null);
          setAsking(true);
        }}
        className={
          variant === "button"
            ? "inline-flex h-8 items-center rounded-md border border-transparent bg-red-600 px-3 text-[13px] font-medium text-white transition-colors hover:bg-red-700"
            : "text-xs font-medium text-fg-subtle transition-colors hover:text-red-600"
        }
      >
        {$t("dashboard.manage.delete")}
      </button>
    </>
  );
}
