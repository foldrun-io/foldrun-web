// Which runner image a step ran on, and what happened to the account's
// browser pod under it — the run page's step header and its one-line note.
//
// A browsing step may run on the slim image and browse through the pod
// (foldrun-core browser-pod.ts). When the pod goes, the step either ran
// again on the full image (it had only read) or failed naming what it had
// written. Both must be readable on the run page without opening the trace.
// Pure, so tests/step-image.test.ts pins the wording.

import { $t } from "@/i18n";
import type { StepRecord } from "@/lib/store";
import { browserPodLine, podTriesLine } from "@/lib/browser-pod";
import { startupBreakdown } from "@/lib/startup";

export interface StepImageView {
  /** The header chip: "slim · browser pod", "full", "slim". */
  label: string;
  /** Why this image — the chip's tooltip. */
  title: string;
}

export interface BrowserPodView {
  line: string;
  /** ok: reconnects that got through or none; warn: re-ran on full; bad: failed. */
  tone: "ok" | "warn" | "bad";
}

export function stepImage(step: Pick<StepRecord, "image">): StepImageView | null {
  const im = step.image;
  if (!im?.variant) return null;
  const label = im.variant === "slim" && im.pod ? $t("components.step-image-model.slimBrowserPod") : im.variant;
  const title = im.why
    ? $t("components.step-image-model.runnerImage", { variant: String(im.variant), why: String(im.why) })
    : im.variant === "slim"
      ? $t("components.step-image-model.runnerImageSlimNoBrowserIn")
      : $t("components.step-image-model.runnerImageFullBrowsersInThe");
  return { label, title };
}

/** The compute this sandbox held, and the agent’s configured figures. */
export function stepHeld(step: Pick<StepRecord, "reserved" | "compute" | "resources" | "actual">): StepImageView | null {
  const r = step.reserved;
  if (!r) return null;
  const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
  const label = $t("components.step-image-model.vcpuGib", { v0: String(n(r.cpus)), v1: String(n(r.memGiB)) });
  const { cpu, memory, disk } = step.resources ?? {};
  const asked = Object.entries(step.compute ?? { vcpu: cpu, memory, disk })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${value}`).join(", ");
  const throttled = step.actual?.throttledSecs;
  const title = [
    $t("components.step-image-model.heldCompute", { compute: label }),
    r.diskGiB === undefined ? null : $t("components.step-image-model.heldDisk", { disk: String(r.diskGiB) }),
    asked ? $t("components.step-image-model.configuredCompute", { compute: asked }) : null,
    typeof throttled === "number" && throttled > 0 ? $t("components.step-image-model.theCpuCapHeldItBack", { v0: String(throttled.toFixed(1)) }) : null,
  ].filter(Boolean).join("\n");
  return { label, title };
}

/**
 * How long the step took to start, and where it went: the chip says until
 * the model's first word (or the last phase marked), the title gives each
 * phase's own share — what FOL-29's cold-start work reads. Null on a step
 * from before 17 Oct 2026, or an in-process one, which marks nothing.
 *
 * Overlap-aware (FOL-74, core startup.ts#startupBreakdown, as the Observe
 * page): a search or browser pod that booted beside the step pod reads as
 * its own lane — "services 8.00s alongside the pod" — the pod's phases keep
 * their own shares, and `go` says how long it was held for the services.
 */
export function stepStartup(step: Pick<StepRecord, "startup">): StepImageView | null {
  const ph = step.startup;
  const spans = startupBreakdown(ph);
  if (!ph || !spans.length) return null;
  const end = ph.model ?? Math.max(...spans.map((x) => x.at));
  const parts = spans.map((x) =>
    x.parallel
      ? $t("components.step-image-model.sAlongsideThePod", { phase: String(x.phase), v1: String(x.took.toFixed(2)) })
      : `${x.phase} +${x.took.toFixed(2)}s${x.waited > 0 ? $t("components.step-image-model.heldSForServices", { v0: String(x.waited.toFixed(2)) }) : ""}`,
  );
  return {
    label: $t("components.step-image-model.startUpS", { v0: String(end.toFixed(1)) }),
    title: `${ph.model != null ? $t("components.step-image-model.untilTheModelSFirstWord") : $t("components.step-image-model.startUpSoFar")}: ${parts.join(" · ")}`,
  };
}

export function browserPodNote(step: Pick<StepRecord, "browserPod">): BrowserPodView | null {
  const p = step.browserPod;
  if (!p) return null;
  // A step that browsed through the pod and never lost it says nothing:
  // the image chip already says where it rendered.
  if (!p.reconnects && !p.lost && !p.fallback && !p.failure) return null;
  return {
    line: browserPodLine(p),
    tone: p.failure ? "bad" : p.fallback || p.lost ? "warn" : "ok",
  };
}

/** The step's tries when the pod was lost under one — the slim go (lost)
 *  and the full re-run, each with its own cost. Null otherwise. */
export function podTries(step: Pick<StepRecord, "tries">): string | null {
  return podTriesLine(step.tries);
}

export interface BrowserPodPanel {
  /** The pod note, or null when the last attempt had nothing to say about
   *  the pod (a retry that ran on full overwrites core's browserPod). */
  line: string | null;
  tone: BrowserPodView["tone"];
  /** The numbered tries, whenever a try was lost — whatever the last
   *  attempt's pod record says. */
  tries: string | null;
}

/** The run page's browser-pod box: the note and the tries, either alone.
 *  slim (lost) → full (failed) → a retry with no pod leaves no note, but
 *  the tries still show the lost go. */
export function browserPodPanel(step: Pick<StepRecord, "browserPod" | "tries">): BrowserPodPanel | null {
  const note = browserPodNote(step);
  const tries = podTries(step);
  if (!note && !tries) return null;
  return { line: note?.line ?? null, tone: note?.tone ?? "warn", tries };
}

/**
 * Which model credential the step ran on (core model-credential.ts) — the
 * chip beside the image: short in the header, the variable in the tooltip.
 * Null on records from before the field existed.
 */
export function stepCredential(step: Pick<StepRecord, "credential">): StepImageView | null {
  const c = step.credential;
  if (!c) return null;
  const label = c.startsWith($t("components.step-image-model.apiKey"))
    ? $t("components.step-image-model.apiKey")
    : c.startsWith($t("components.step-image-model.claudeLoginToken"))
      ? $t("components.step-image-model.claudeLogin")
      : c.startsWith($t("components.step-image-model.bearerToken"))
        ? $t("components.step-image-model.gatewayToken")
        : c.startsWith("provider:")
          ? $t("components.step-image-model.ownProvider")
          : $t("components.step-image-model.noCredential");
  return { label, title: $t("components.step-image-model.modelCredential", { c: String(c) }) };
}

/** What a step changed that was not taken back to the workspace —
 *  configuration and code, which a run proposes and a person applies
 *  (core copy-back.ts, FOL-96). Null when nothing was refused. */
export interface RefusedView {
  line: string;
  paths: string[];
}

export function stepRefused(step: Pick<StepRecord, "refused">): RefusedView | null {
  const r = step.refused;
  if (!r?.length) return null;
  const config = r.filter((x) => x.kind === "config").length;
  const code = r.length - config;
  const what = [config ? "configuration" : null, code ? "code" : null].filter(Boolean).join(" and ");
  return {
    line:
      $t("components.step-image-model.thisStepChangedTheWorkspaceS", { what: String(what), changes: String(r.length === 1 ? $t("components.step-image-model.thatChangeWas") : $t("components.step-image-model.thoseChangesWere")) }) +
      $t("components.step-image-model.aRunDoesnTChangeIts"),
    paths: r.map((x) => x.path),
  };
}
