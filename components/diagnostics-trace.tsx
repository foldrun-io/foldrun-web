"use client";

// The opt-in trace on the Diagnostics page (FOL-581): an admin switches it on
// for a few minutes; the gateway then keeps what the model asked this
// account's tools to do (names and inputs, secrets masked), never a prompt, a
// reply or a result. server: app/v1/organization/diagnostics/trace/route.ts.

import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { SettingsCard, Callout } from "@foldrun/ui/react/page";
import { Button } from "@foldrun/ui/react/button";
import { useConfirm } from "@foldrun/ui/react/confirm";

export function DiagnosticsTraceCard({ tenant, on, until, mayManage }: { tenant: string; on: boolean; until: string | null; mayManage: boolean }) {
  const router = useRouter();
  const [confirm, dialog] = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headers = { "content-type": "application/json", "x-foldrun-organization": tenant };

  const send = async (start: boolean, forget = false) => {
    if (start && !(await confirm({ title: $t("components.diagnostics-trace.startTitle"), body: $t("components.diagnostics-trace.startBody"), confirmLabel: $t("components.diagnostics-trace.start") }))) return;
    setBusy(true);
    setError(null);
    try {
      const res = start
        ? await fetch("/v1/organization/diagnostics/trace", { method: "POST", headers, body: JSON.stringify({ minutes: 30 }) })
        : forget
          ? await fetch("/v1/organization/diagnostics/trace?forget=1", { method: "DELETE", headers })
          : await fetch("/v1/organization/diagnostics/trace", { method: "DELETE", headers });
      const answer = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) setError(answer.error ?? `HTTP ${res.status}`);
      else router.refresh();
    } catch (err) {
      setError($t("components.diagnostics-trace.unreachable", { v0: String(err instanceof Error ? err.message : String(err)) }));
    }
    setBusy(false);
  };

  return (
    <SettingsCard title={$t("components.diagnostics-trace.title")} description={withLearnMore($t("components.diagnostics-trace.about"), "api-usage#trace-tool-calls-opt-in")}>
      {error && <Callout tone="danger" role="alert">{error}</Callout>}
      {on && <Callout tone="warning">{$t("components.diagnostics-trace.onUntil", { v0: String(until ? until.slice(11, 16) : "") })}</Callout>}
      {mayManage ? (
        <div className="flex flex-wrap gap-2">
          {on ? (
            <Button variant="secondary" disabled={busy} onClick={() => void send(false)}>{$t("components.diagnostics-trace.stop")}</Button>
          ) : (
            <Button disabled={busy} onClick={() => void send(true)}>{$t("components.diagnostics-trace.start")}</Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => void send(false, true)}>{$t("components.diagnostics-trace.forget")}</Button>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">{$t("components.diagnostics-trace.adminOnly")}</p>
      )}
      {dialog}
    </SettingsCard>
  );
}
