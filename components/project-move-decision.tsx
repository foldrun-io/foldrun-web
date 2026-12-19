"use client";

import { useRef, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Callout } from "@foldrun/ui/react/page";
import Link from "@foldrun/ui/react/link";
import { $t } from "@/i18n";
import { PROJECT_MOVE_STATUS_LABEL } from "@/components/value-labels";
import type { MoveAction, MoveStatus } from "@/platform/project-move-offers";
import type { moveReceipt } from "@/server/project-move-offers";

type Receipt = ReturnType<typeof moveReceipt>;
export async function moveRequest<T>(path: string, tenant: string, userId: string, body?: unknown, key?: string): Promise<T> {
  const headers = { "x-foldrun-account": tenant, "x-foldrun-as": userId };
  const res = body === undefined ? await fetch(path, { headers }) : await fetch(path, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", "idempotency-key": key ?? crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(error.code ?? error.error?.code);
  }
  return res.json() as Promise<T>;
}

export function MoveState({ offer }: { offer: Receipt }) {
  return <span className="text-sm text-fg-muted">{PROJECT_MOVE_STATUS_LABEL[offer.status]}</span>;
}

function actionLabel(action: MoveAction) {
  switch (action) {
    case "accept": return $t("workspace.project-move.accept");
    case "decline": return $t("workspace.project-move.decline");
    case "cancel": return $t("workspace.project-move.cancel");
    case "propose_name": return $t("workspace.project-move.propose");
    case "confirm_name": return $t("workspace.project-move.confirm");
  }
}

function decisionError(code: string) {
  switch (code) {
    case "stale_review": return $t("workspace.project-move.staleReview");
    case "move_name_conflict": return $t("workspace.project-move.nameTaken");
    case "move_expired": return PROJECT_MOVE_STATUS_LABEL.expired;
    case "plan_limit": return $t("workspace.project-move.projectFull");
    case "fresh_sign_in_required": return $t("workspace.project-move.freshSignIn");
    default: return $t("workspace.project-move.decisionError");
  }
}

export function MoveDecision({ tenant, userId, offer, action, projectName, reviewVersion, onDone, disabled, refresh }: {
  tenant: string; userId: string; offer: Receipt; action: MoveAction; projectName?: string; reviewVersion?: string;
  onDone: (status: MoveStatus) => void; disabled?: boolean; refresh?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ body: string; id: string } | null>(null);
  async function decide() {
    setBusy(true);
    setError(null);
    try {
      const body = { action, projectName, reviewVersion, ...(action === "accept" ? { execute: true } : {}) };
      const serialized = JSON.stringify(body);
      if (request.current?.body !== serialized) request.current = { body: serialized, id: crypto.randomUUID() };
      const result = await moveRequest<{ status: MoveStatus }>(
        `/v1/organization/project-moves/${encodeURIComponent(offer.id)}/decision`, tenant, userId, body, request.current.id,
      );
      onDone(result.status);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <Button disabled={busy || disabled} onClick={() => void decide()}>{actionLabel(action)}</Button>
      {error !== null && <Callout tone="danger">
        {decisionError(error)}
        {error === "fresh_sign_in_required" && (
          <Link className="ms-2 underline" href={`/login?next=${encodeURIComponent(`/dashboard/inbox?move=${offer.id}`)}`}>
            {$t("workspace.project-move.signIn")}
          </Link>
        )}
        {error === "stale_review" && refresh && (
          <Button className="ms-2" onClick={() => { setError(null); refresh(); }}>{$t("workspace.project-move.refresh")}</Button>
        )}
      </Callout>}
    </div>
  );
}
