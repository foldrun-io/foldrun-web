// The environments a workspace's agents need, and whether each is built —
// what GET /v1/workspaces/<ws>/runtimes answers (and `foldrun deploy`
// polls), on the workspace overview. One row per distinct runtime: its
// packages, the agents that use it, and the last build's outcome, with the
// installer's own error when it failed. A workspace whose agents declare no
// `runtime:` renders nothing.

import { fromPlatformEnglish } from "@/components/value-labels";
import { $rich, $t, localized } from "@/i18n";
import { Chip, Panel, type Tone } from "@foldrun/ui/react/page";
import { LocalTime } from "./local-time";

export interface RuntimeRow {
  fingerprint: string;
  agents: string[];
  python: string | boolean | null;
  packages: string[];
  npm: string[];
  /** Debian packages (runtime: system:), apt-installed before the step. */
  system?: string[];
  rejected: string[];
  /** "ready" | "failed" | "building" | "pending" | "on first run" */
  state: string;
  error: string | null;
  at: string | null;
}

const VARIANT: Record<string, Tone> = {
  ready: "good",
  failed: "bad",
  building: "info",
  pending: "default",
};

const SAYS: Record<string, string> = localized(() => ({
  ready: $t("components.workspace-runtimes.builtRunsStartWithTheseInstalled"),
  failed: $t("components.workspace-runtimes.theLastBuildFailedARun"),
  building: $t("components.workspace-runtimes.buildingNow"),
  pending: $t("components.workspace-runtimes.waitingForTheWorkerToBuild"),
  "on first run": $t("components.workspace-runtimes.installedWhenARunFirstNeeds"),
}));

export function RuntimesPanel({ runtimes }: { runtimes: RuntimeRow[] }) {
  if (runtimes.length === 0) return null;
  const failed = runtimes.filter((r) => r.state === "failed").length;
  return (
    <Panel
      title={$t("components.workspace-runtimes.runtimes")}
      count={runtimes.length}
      actions={failed > 0 ? <span className="text-sm font-medium text-danger">{$t("components.workspace-runtimes.failed", { failed: String(failed) })}</span> : undefined}
      flush
    >
      <ul className="divide-y divide-line">
        {runtimes.map((r) => (
          <li key={r.fingerprint} className="px-5 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Chip tone={VARIANT[r.state] ?? "default"} pulse={r.state === "building"}>{fromPlatformEnglish("runtimeState", r.state)}</Chip>
              <span className="min-w-0 truncate font-mono text-xs text-fg">
                {[
                  r.python ? `python${typeof r.python === "string" ? ` ${r.python}` : ""}` : null,
                  ...r.packages,
                  ...r.npm.map((p) => `npm:${p}`),
                  ...(r.system ?? []).map((p) => `apt:${p}`),
                ]
                  .filter(Boolean)
                  .join(" · ") || $t("components.workspace-runtimes.noPackages")}
              </span>
              <span className="ms-auto shrink-0 text-xs text-fg-muted">
                {r.agents.join(", ")}
                {r.at && <> · <LocalTime iso={r.at} /></>}
              </span>
            </div>
            <p className="mt-1 text-sm text-fg-muted">{SAYS[r.state] ?? r.state}</p>
            {r.rejected.length > 0 && (
              <p className="mt-1 text-xs text-warning">
                {$rich("components.workspace-runtimes.notValidRequirementsDropped", { join: r.rejected.join(", "), span: (chunks) => <span className="font-mono">{chunks}</span> })}
              </p>
            )}
            {r.error && (
              <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-danger-line bg-danger-soft px-2.5 py-1.5 font-mono text-[11px] text-danger">
                {r.error}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
