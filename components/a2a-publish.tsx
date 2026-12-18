"use client";

// "Publish over A2A" on a flow card (1 Nov 2026): whether outside agents with
// an A2A key may call this flow, and what its agent card says. It edits the
// flow's `a2a:` through PATCH /v1/projects/<ws>/flows/<f> { a2a } — the
// same file everything else edits — and shows where the card is served, with
// a curl to try it. Publishing is an admin's (project:manage); the server
// refuses anyone else, and the control says so before they try.
//
// FOL-112: an agent of the flow that holds a secret and can run code is
// named here before the first publish — its answer goes back to the caller,
// who can ask for the secret in it — and the flow is not published (nor
// served new tasks) until an admin ticks "accept" for it, which writes
// `a2a: accept_risk: [<agent>]`.

import { $rich, $t, $el } from "@/i18n";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Input, Textarea, labelClass } from "@foldrun/ui/react/input";
import { cn } from "@foldrun/ui/react/cn";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Globe } from "lucide-react";
import { CopyField } from "@/components/copy-field";
import { useCan } from "@/components/role";
import { a2aBodyOf, a2aCurl, a2aFormOf, a2aRiskState, type A2aForm, type A2aRisk } from "@/components/a2a-model";
import { Callout } from "@foldrun/ui/react/page";
import { Switch, Checkbox } from "@foldrun/ui/react/choice";
import { Tooltip } from "@foldrun/ui/react/tooltip";

interface Published {
  publish: boolean;
  name: string | null;
  description: string | null;
  examples: string[];
  publicCard: boolean;
  input?: unknown;
  acceptRisk?: string[];
}

interface Where {
  card: string;
  url: string;
}

export type { Published as A2aPublished };

export function A2aPublish({ workspace, tenant, flow, initial, startOpen = false }: { workspace: string; tenant: string; flow: string; initial: Published | null; /** Open on mount: the A2A door's "Publish a flow" picked this flow. */ startOpen?: boolean }) {
  const router = useRouter();
  const mayManage = useCan("project:manage");
  const [open, setOpen] = useState(startOpen);
  // Opened from the start, the card's address is read once, as a click on the button would.
  const [startedOpen] = useState(startOpen);
  useEffect(() => {
    if (startedOpen) void locate();
    // locate is this render's; reading once on mount is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedOpen]);
  const [form, setForm] = useState<A2aForm>(a2aFormOf(initial));
  const [saved, setSaved] = useState<A2aForm>(a2aFormOf(initial));
  const [where, setWhere] = useState<Where | null>(null);
  const [risks, setRisks] = useState<A2aRisk[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headers: Record<string, string> = { "content-type": "application/json", ...(tenant !== "default" ? { "x-foldrun-organization": tenant } : {}) };

  // Where the card is served — the server's answer, from the install's own
  // address (never this browser's), read when the panel opens.
  async function locate() {
    const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/a2a`, { headers }).catch(() => null);
    const d = res && res.ok ? ((await res.json().catch(() => null)) as { flows?: { flow: string; card: string; url: string }[]; risks?: A2aRisk[] } | null) : null;
    const hit = d?.flows?.find((f) => f.flow === flow);
    setWhere(hit ? { card: hit.card, url: hit.url } : null);
    setRisks(Array.isArray(d?.risks) ? d.risks : []);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/flows/${encodeURIComponent(flow)}`, { method: "PATCH", headers, body: JSON.stringify({ a2a: a2aBodyOf(form) }) });
      const d = (await res.json().catch(() => ({}))) as { error?: string; flow?: { a2a?: Published | null } };
      if (!res.ok) throw new Error(d.error ?? `${res.status}`);
      const next = a2aFormOf(d.flow?.a2a ?? null);
      setForm(next);
      setSaved(next);
      await locate();
      router.refresh();
      // A client list on the page (the A2A door) keeps its own copy: tell it.
      window.dispatchEvent(new Event("foldrun:a2a-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = <K extends keyof A2aForm>(k: K, v: A2aForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const risk = a2aRiskState(flow, risks, form);
  const accept = (agent: string, on: boolean) => set("acceptRisk", on ? [...new Set([...form.acceptRisk, agent])].sort() : form.acceptRisk.filter((a) => a !== agent));

  if (!open) {
    return (
      <Tooltip label={initial?.publish ? $t("components.a2a-publish.publishedOverA2aOutsideAgentsWith") : $t("components.a2a-publish.letOutsideAgentsCallThisFlow")}>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            void locate();
          }}
          className={buttonVariants({ variant: "secondary" })}
        >
          <Globe aria-hidden />
          {initial?.publish ? $t("components.a2a-publish.changePublishing") : $t("components.a2a-publish.publishOverA2a")}
        </button>
      </Tooltip>
    );
  }

  return (
    <div className="w-full rounded-lg border border-line bg-sunken p-4">
      <p className="text-xs text-fg-muted">
        {$t("components.a2a-publish.aPublishedFlowCanBeCalled")}
        {!mayManage && <span className="ms-1 font-medium text-fg-secondary">{$t("components.a2a-publish.publishingNeedsTheAdminRole")}</span>}
      </p>
      <fieldset disabled={!mayManage || busy} className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm text-fg-secondary sm:col-span-2">
          {$rich("components.a2a-publish.publishedOutsideAgentsWithAnA2a", { switch: $el(<Switch checked={form.publish} onCheckedChange={(checked: boolean) => set("publish", checked)} />) })}
        </label>
        <label>
          <span className={labelClass}>{$t("components.a2a-publish.cardName")}</span>
          <Input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder={flow} maxLength={100} className="w-full" />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-fg-secondary">
          {$rich("components.a2a-publish.publicCardReadableWithoutAKey", { switch: $el(<Switch checked={form.publicCard} onCheckedChange={(checked: boolean) => set("publicCard", checked)} />) })}
        </label>
        <label className="sm:col-span-2">
          <span className={labelClass}>{$t("components.a2a-publish.description")}</span>
          <Textarea
            value={form.description}
            onChange={(e) => set("description", e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder={$t("components.a2a-publish.whatThisAgentDoesForThe")}
            className="w-full"
          />
        </label>
        <label className="sm:col-span-2">
          <span className={labelClass}>{$t("components.a2a-publish.exampleRequestsOnePerLine")}</span>
          <Textarea value={form.examples} onChange={(e) => set("examples", e.target.value)} rows={2} className="w-full font-mono text-xs" />
        </label>
      </fieldset>
      {risk.items.length > 0 && (
        <Callout tone="warning" className="mt-3 p-3 text-xs text-fg-secondary" role="alert">
          <p className="font-medium text-warning">{$t("components.a2a-publish.theAnswerGoesBackToThe")}</p>
          <p className="mt-1">
            {$t("components.a2a-publish.aSecretAndCanRunCode", { length: risk.items.length })}
          </p>
          <ul className="mt-2 space-y-1">
            {risk.items.map((r) => (
              <li key={r.agent}>
                <label className="flex items-center gap-2">
                  <Checkbox checked={r.accepted} disabled={!mayManage || busy} onCheckedChange={(checked: boolean) => accept(r.agent, checked)} />
                  <span>
                    {$rich("components.a2a-publish.acceptForHolds", { agent: r.agent, span: (chunks) => <span className="font-mono">{chunks}</span>, join: r.secrets.slice(0, 3).join(", "), value: r.secrets.length > 3 ? ", …" : "" })}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-fg-subtle">{$t("components.a2a-publish.writtenAsA2aAcceptRiskIn")}</p>
        </Callout>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Tooltip label={!mayManage ? $t("components.a2a-publish.publishingAFlowNeedsTheAdmin") : risk.blocks ? $t("components.a2a-publish.acceptTheRiskForEachAgent") : undefined}>
          <span className="inline-flex">
            <button
              type="button"
              onClick={save}
              disabled={!mayManage || busy || !dirty || risk.blocks}
              className={buttonVariants({ variant: "primary", size: "md" })}
            >
              {busy ? $t("components.a2a-publish.saving") : $t("components.a2a-publish.save")}
            </button>
          </span>
        </Tooltip>
        <button type="button" onClick={() => { setForm(saved); setError(null); setOpen(false); }} className={buttonVariants({ variant: "ghost", size: "md" })}>
          {$t("components.a2a-publish.close")}
        </button>
        {error && <span role="alert" className="text-xs text-danger">{error}</span>}
        <span className="ms-auto text-xs text-fg-subtle">{$t("components.a2a-publish.a2aInTheFlow")}</span>
      </div>
      {where && saved.publish && (
        <div className="mt-3 space-y-2 border-t border-line-faint pt-3">
          <div>
            <span className={labelClass}>{$t("components.a2a-publish.agentCard")}</span>
            <CopyField label={$t("components.a2a-publish.agentCard")} value={where.card} className="mt-1" />
          </div>
          <div>
            <span className={labelClass}>{$t("components.a2a-publish.tryItWithAnA2aKey")}</span>
            <CopyBlock text={a2aCurl(where.url, { text: saved.examples.split("\n")[0]?.trim() || $t("components.a2a-publish.hello") })} />
          </div>
        </div>
      )}
      {!saved.publish && <p className="mt-3 text-xs text-fg-subtle">{$t("components.a2a-publish.notPublishedTheCardAndThe")}</p>}
    </div>
  );
}

/** A multi-line command with a Copy button (CopyField is one line). */
function CopyBlock({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="mt-1">
      <pre className="overflow-x-auto rounded-md border border-line bg-surface p-2 font-mono text-[11px] leading-relaxed text-fg-secondary">{text}</pre>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          } catch {
            // the block is selectable; the button was a convenience
          }
        }}
        className={cn(buttonVariants({ variant: "secondary", size: "md" }), "mt-1")}
      >
        {done ? $t("components.a2a-publish.copied") : $t("components.a2a-publish.copyCurl")}
      </button>
    </div>
  );
}
