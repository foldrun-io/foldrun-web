"use client";

// What rolling back to a revision would change, before anyone confirms it.
//
// POST /deploy's dryRun wants every file of the tree in the body — which
// the browser does not have for an old revision. Putting an old revision's
// snapshot live is exactly what a restore does (server/restore.ts: same
// deployWorkspace, same kept-on-deploy rule), so the preview is
// POST /restore { to, dryRun }:
// each file it would change, bring back or remove, with the diff, and the
// runs in flight that would refuse it, and what the deploy checks say of
// that tree: `issues` refuse it, `warnings` do not.

import { FILE_CHANGE_LABEL, labelOf } from "@/components/value-labels";
import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import { Chip, Callout } from "@foldrun/ui/react/page";
import { Disclosure } from "@foldrun/ui/react/disclosure";

type DiffOp = { kind: "same" | "add" | "del"; text: string };

export interface DeployPreviewPlan {
  to: { sha: string; at: string; by: string; message: string };
  from: string | null;
  added: string[];
  updated: string[];
  removed: string[];
  files: { path: string; change: "added" | "updated" | "removed"; diff: DiffOp[] }[];
  blockedBy: string[];
  noop: boolean;
  issues?: { where?: string; message: string }[];
  warnings?: { where?: string; message: string }[];
}

function Diff({ ops }: { ops: DiffOp[] }) {
  // Changed lines with two lines of context; long runs of sameness folded.
  const keep = ops.map((o, i) => o.kind !== "same" || ops.slice(Math.max(0, i - 2), i + 3).some((x) => x.kind !== "same"));
  const out: React.ReactNode[] = [];
  let folded = 0;
  ops.forEach((o, i) => {
    if (!keep[i]) {
      folded++;
      return;
    }
    if (folded) {
      out.push(<div key={`f${i}`} className="text-fg-subtle">{$t("components.deploy-preview.unchanged", { folded: String(folded) })}</div>);
      folded = 0;
    }
    out.push(
      <div key={i} className={o.kind === "add" ? "bg-success-soft text-success" : o.kind === "del" ? "bg-danger-soft text-danger" : "text-fg-muted"}>
        {o.kind === "add" ? "+ " : o.kind === "del" ? "- " : "  "}
        {o.text}
      </div>,
    );
  });
  if (folded) out.push(<div key="tail" className="text-fg-subtle">{$t("components.deploy-preview.unchanged", { folded: String(folded) })}</div>);
  return <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-line-faint p-2 font-mono text-[11px] leading-4">{out}</pre>;
}

/** Fetches the plan for `to` (a sha, branch or tag) and shows it. */
export function DeployPreview({ workspace, tenant, to }: { workspace: string; tenant: string; to: string }) {
  const [plan, setPlan] = useState<DeployPreviewPlan | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/v1/projects/${encodeURIComponent(workspace)}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      body: JSON.stringify({ to, dryRun: true }),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as DeployPreviewPlan & { error?: string };
        if (!live) return;
        if (!res.ok) setError(body.error ?? `HTTP ${res.status}`);
        else setPlan(body);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [workspace, tenant, to]);

  if (error) return <p className="text-xs text-danger">{$t("components.deploy-preview.couldNotPreview", { error: error })}</p>;
  if (!plan) return <p className="text-xs text-fg-muted">{$t("components.deploy-preview.workingOutWhatWouldChange")}</p>;
  if (plan.noop) return <p className="text-xs text-fg-muted">{$t("components.deploy-preview.mainAlreadyMatchesThisTreeDeploying")}</p>;

  return (
    <div className="space-y-2">
      <p className="text-xs text-fg-secondary">
        {$t("components.deploy-preview.changedAddedRemovedStorageStateRuns", { length: String(plan.updated.length), length2: String(plan.added.length), length3: String(plan.removed.length) })}
      </p>
      {plan.blockedBy.length > 0 && (
        <p className="text-xs text-warning">
          {$t("components.deploy-preview.runInFlightTheDeployIs", { length: plan.blockedBy.length, join: plan.blockedBy.join(", ") })}
        </p>
      )}
      {plan.issues && plan.issues.length > 0 && (
        <Callout tone="danger" className="px-3 py-2 text-xs">
          {$t("components.deploy-preview.itWouldNotPassTheDeploy")}
          <ul className="mt-0.5 list-inside list-disc font-mono text-[11px]">
            {plan.issues.map((i, n) => (
              <li key={n}>{(i.where ? `${i.where}: ` : "") + i.message}</li>
            ))}
          </ul>
        </Callout>
      )}
      {plan.warnings && plan.warnings.length > 0 && (
        <Callout tone="warning" className="px-3 py-2 text-xs">
          {$t("components.deploy-preview.itWouldDeployWith", { length: plan.warnings.length })}
          <ul className="mt-0.5 list-inside list-disc font-mono text-[11px]">
            {plan.warnings.map((i, n) => (
              <li key={n}>{(i.where ? `${i.where}: ` : "") + i.message}</li>
            ))}
          </ul>
        </Callout>
      )}
      <ul className="space-y-1">
        {plan.files.map((f) => (
          <li key={f.path} className="overflow-hidden rounded-md border border-line bg-surface">
            <Disclosure summaryClassName="flex items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-sunken" summary={<><Chip tone={f.change === "removed" ? "bad" : f.change === "added" ? "good" : "info"}>{labelOf(FILE_CHANGE_LABEL, f.change)}</Chip>
                <span className="truncate font-mono">{f.path}</span></>}>
              <Diff ops={f.diff} />
            </Disclosure>
          </li>
        ))}
      </ul>
    </div>
  );
}
