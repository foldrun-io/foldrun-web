"use client";

// API keys → Customers → the end customers the plan counts (plan limits
// slice 1b, FOL-713 step 6; owner decisions 5 Dec 2026): every id the
// account's runs and gateway calls named, or an admin added, and not
// forgotten. An admin over every project sees the list, forgets one (its
// slot is free again; nothing else of it is deleted) and adds ids by hand
// (while ids are only being recorded, every one; after that, as the plan
// allows). GET/POST /v1/customers/tracked, POST …/tracked/forget.

import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Textarea } from "@foldrun/ui/react/input";
import { SettingsCard } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { LocalTime } from "@/components/local-time";
import { WithEmails } from "@/components/email";

export interface TrackedRow {
  customer: string;
  firstSeenAt: string;
  via: "run" | "gateway" | "import" | "admin";
  addedBy: string | null;
}

interface Props {
  tenant: string;
  customers: TrackedRow[];
  next: string | null;
  count: number;
  /** The plan's figure; null: not set (limits off) or nothing to hold. */
  allowed: number | "unlimited" | boolean | null;
  phase: "record-only" | "enforced";
}

type AddResult = { customer: string; result: "added" | "already" | "refused"; error?: string };

const VIA: Record<TrackedRow["via"], () => string> = {
  run: () => $t("settings.tracked.viaRun"),
  gateway: () => $t("settings.tracked.viaGateway"),
  import: () => $t("settings.tracked.viaImport"),
  admin: () => $t("settings.tracked.viaAdmin"),
};

export function TrackedCustomersCard({ tenant, customers, next, count: initialCount, allowed, phase }: Props) {
  const router = useRouter();
  const [ask, dialog] = useConfirm();
  const [rows, setRows] = useState(customers);
  const [count, setCount] = useState(initialCount);
  const [cursor, setCursor] = useState(next);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const headers = { "x-foldrun-organization": tenant, "content-type": "application/json" };

  const call = async (url: string, init: RequestInit): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> => {
    const res = await fetch(url, { ...init, headers });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, body };
  };
  const messageOf = (body: Record<string, unknown>, status: number): string => {
    const e = body.error as { message?: string } | string | undefined;
    return typeof e === "string" ? e : (e?.message ?? $t("settings.tracked.refused", { status: String(status) }));
  };

  const more = async () => {
    if (!cursor) return;
    setBusy(true);
    setError(null);
    try {
      const r = await call(`/v1/customers/tracked?limit=50&cursor=${encodeURIComponent(cursor)}`, { method: "GET" });
      if (!r.ok) throw new Error(messageOf(r.body, r.status));
      setRows([...rows, ...((r.body.customers as TrackedRow[]) ?? [])]);
      setCursor((r.body.next as string | null) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const forget = async (id: string) => {
    const ok = await ask({ title: $t("settings.tracked.forgetTitle", { id }), body: $t("settings.tracked.forgetBody"), confirmLabel: $t("settings.tracked.forget") });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const r = await call("/v1/customers/tracked/forget", { method: "POST", body: JSON.stringify({ customers: [id] }) });
      if (!r.ok) throw new Error(messageOf(r.body, r.status));
      setRows(rows.filter((x) => x.customer !== id));
      setCount((n) => Math.max(0, n - 1));
      setSaid($t("settings.tracked.forgotten", { id }));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const ids = [...new Set(text.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))];
    if (!ids.length) return;
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const r = await call("/v1/customers/tracked", { method: "POST", body: JSON.stringify({ customers: ids }) });
      const results = (r.body.results as AddResult[] | undefined) ?? [];
      if (!r.ok && !results.length) throw new Error(messageOf(r.body, r.status));
      const added = results.filter((x) => x.result === "added").length;
      const already = results.filter((x) => x.result === "already").length;
      const refused = results.filter((x) => x.result === "refused");
      setSaid($t("settings.tracked.addedSummary", { added, already }));
      if (refused.length) setError($t("settings.tracked.refusedSome", { n: refused.length, first: refused[0]!.customer, why: refused[0]!.error ?? "" }));
      setText(refused.map((x) => x.customer).join("\n"));
      // The first page again, so the ids just added show (the messages above stay).
      const page = await call("/v1/customers/tracked?limit=50", { method: "GET" });
      if (page.ok) {
        setRows((page.body.customers as TrackedRow[]) ?? []);
        setCursor((page.body.next as string | null) ?? null);
        setCount(Number(page.body.count ?? count));
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const figure = allowed === null || typeof allowed === "boolean" ? $t("settings.tracked.notSet") : allowed === "unlimited" ? $t("settings.tracked.unlimited") : String(allowed);
  return (
    <SettingsCard title={$t("settings.tracked.title")} description={phase === "enforced" ? withLearnMore($t("settings.tracked.descriptionEnforced"), "runs#end-customers") : withLearnMore($t("settings.tracked.descriptionRecordOnly"), "runs#end-customers")}>
      <p className="text-[13px] text-fg-muted">{$t("settings.tracked.count", { count, figure })}</p>
      {rows.length === 0 ? (
        <p className="mt-2 text-[13px] text-fg-muted">{$t("settings.tracked.none")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line rounded-md border border-line">
          {rows.map((x) => (
            <li key={x.customer} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate font-mono text-fg">
                <WithEmails text={x.customer} />
              </span>
              <span className="shrink-0 text-xs text-fg-subtle">
                {VIA[x.via]()}
                {x.addedBy ? (
                  <>
                    {" · "}
                    <WithEmails text={x.addedBy} />
                  </>
                ) : null}
                {" · "}
                <LocalTime iso={x.firstSeenAt} options={{ day: "numeric", month: "short", year: "numeric" }} />
              </span>
              <Button variant="ghost" size="xs" disabled={busy} onClick={() => void forget(x.customer)}>
                {$t("settings.tracked.forget")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-2">
          <Button variant="secondary" size="xs" disabled={busy} onClick={() => void more()}>
            {$t("settings.tracked.more")}
          </Button>
        </div>
      )}
      <div className="mt-4 border-t border-line-faint pt-3">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={$t("settings.tracked.addPlaceholder")} aria-label={$t("settings.tracked.addLabel")} className="w-full font-mono text-xs" />
        <p className="mt-1 text-[11px] text-fg-subtle">{phase === "enforced" ? $t("settings.tracked.addHintEnforced") : $t("settings.tracked.addHintRecordOnly")}</p>
        <div className="mt-2 flex justify-end">
          <Button variant="secondary" disabled={busy || !text.trim()} onClick={() => void add()}>
            {$t("settings.tracked.add")}
          </Button>
        </div>
      </div>
      {said && <p className="mt-2 text-xs text-success">{said}</p>}
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
      {dialog}
    </SettingsCard>
  );
}
