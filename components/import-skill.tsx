"use client";

// "Import skill": bring one skill a person has elsewhere (Claude Code, Codex,
// a .skill archive) into this project's skills/ or the team library.
//
//   1. drop or pick the .skill / .zip      POST …?dryRun=1 — the review
//   2. read what it found, in three groups: cannot install (block), needs
//      your OK (confirm), for your information (info); what was changed in
//      it; its files. A taken name asks for another, or Overwrite.
//   3. Install                             POST …?expect=<digest>[&overwrite=1&expectPlan=<planDigest>]
//
// Install stays off while a blocking finding stands, and until "I've read
// these" is ticked when there is anything to confirm. What is installed is
// exactly what was reviewed: the server refuses (409 stale) otherwise.
// Routes: server/skill-import.ts. Plan: foldrun-infra docs/skill-import-plan.md.

import { withLearnMore } from "@/components/learn-more";
import { $rich, $t } from "@/i18n";
import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Input, labelClass } from "@foldrun/ui/react/input";
import { Checkbox } from "@foldrun/ui/react/choice";
import { useFilePicker } from "@foldrun/ui/react/file-button";
import { Dialog, DialogContent, DialogTitle } from "@foldrun/ui/react/dialog";
import { Chip, Tag } from "@foldrun/ui/react/page";
import { cn } from "@foldrun/ui/react/cn";
import { useAccountWide, useCan } from "@/components/role";
import { labelOf, SKILL_SOURCE_LABEL } from "@/components/value-labels";

type Level = "block" | "confirm" | "info";
interface Finding {
  rule: string;
  level: Level;
  file: string;
  line?: number;
  message: string;
}
interface Review {
  kind: "skill";
  name: string;
  originalName: string;
  source: string;
  dir: string;
  findings: Finding[];
  conversion: { file: string; change: string; reason: string }[];
  files: { path: string; bytes: number }[];
  left: string[];
  digest: string;
  planDigest: string;
  plan: { add: string[]; overwrite: string[]; unchanged: string[]; keep: string[] };
  clash: null | { folder: boolean; otherSkill: string | null };
  blocking: boolean;
  installable: boolean;
  refusal: string | null;
}
interface Installed {
  name: string;
  dir: string;
  written: string[];
  revision: string | null;
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ACCEPT = ".skill,.zip,application/zip";

export function ImportSkillButton({ tenant, workspace }: { tenant: string; /** The project; none for the team library. */ workspace?: string }) {
  const router = useRouter();
  const mayWrite = useCan("project:write");
  const mayInstruct = useCan("instructions:write");
  const accountWide = useAccountWide();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  // The name being typed, and the one the review on screen was made with:
  // Install sends what was reviewed, never the draft.
  const [as, setAs] = useState("");
  const [reviewed, setReviewed] = useState<{ as: string; overwrite: boolean }>({ as: "", overwrite: false });
  // Each review asked for has a number; only the newest one's answer lands
  // (a slower answer for an earlier file, or one after close, is dropped).
  const ask = useRef(0);
  const [overwrite, setOverwrite] = useState(false);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Installed | null>(null);
  const [over, setOver] = useState(false);
  // An install on its way: the write is not taken back by closing, so the
  // dialog stays until its answer lands.
  const [installing, setInstalling] = useState(false);
  const picker = useFilePicker({ accept: ACCEPT, onFiles: ([f]) => f && choose(f) });

  const send = async (f: File, q: URLSearchParams) => {
    const init = { method: "POST", headers: { "content-type": "application/zip", "foldrun-version": "2026-12-17", "x-foldrun-organization": tenant }, body: f };
    const r = workspace
      ? await fetch(`/v1/projects/${encodeURIComponent(workspace)}/import?kind=skill&${q.toString()}`, init)
      : await fetch(`/v1/organization/skills/import?${q.toString()}`, { method: "POST", headers: init.headers, body: f });
    const body = await r.json().catch(() => null);
    if (r.ok && (!body || typeof body !== "object")) throw new Error(`HTTP ${r.status}`);
    if (!r.ok) throw Object.assign(new Error(typeof body?.error === "string" ? body.error : (body?.error?.message ?? `HTTP ${r.status}`)), { status: r.status });
    return body;
  };

  /** The review, again, for these choices (a new name, overwrite). */
  const check = async (f: File, opts: { as: string; overwrite: boolean }) => {
    const mine = ++ask.current;
    setBusy(true);
    setError(null);
    setAck(false);
    try {
      const q = new URLSearchParams({ dryRun: "1" });
      if (opts.as) q.set("as", opts.as);
      if (opts.overwrite) q.set("overwrite", "1");
      const r = (await send(f, q)) as Review;
      if (mine !== ask.current) return;
      // A review is only one with its findings, plan and digest.
      if (!Array.isArray(r.findings) || !Array.isArray(r.files) || !r.plan || typeof r.digest !== "string") throw new Error($t("components.import-skill.unreadable"));
      setReview(r);
      setReviewed(opts);
      // What was ticked was for the findings shown before: read these again.
      setAck(false);
    } catch (err) {
      if (mine !== ask.current) return;
      setReview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mine === ask.current) setBusy(false);
    }
  };

  const choose = (f: File) => {
    setFile(f);
    setAs("");
    setOverwrite(false);
    setReview(null);
    setDone(null);
    void check(f, { as: "", overwrite: false });
  };

  const install = async () => {
    if (!file || !review) return;
    const mine = ++ask.current;
    setBusy(true);
    setInstalling(true);
    setError(null);
    try {
      const q = new URLSearchParams({ expect: review.digest });
      if (reviewed.as) q.set("as", reviewed.as);
      if (reviewed.overwrite) {
        q.set("overwrite", "1");
        q.set("expectPlan", review.planDigest);
      }
      const r = await send(file, q);
      if (mine !== ask.current) return;
      if (typeof r.name !== "string" || !Array.isArray(r.written)) throw new Error($t("components.import-skill.unreadable"));
      setDone({ name: r.name, dir: r.dir, written: r.written ?? [], revision: typeof r.revision === "string" ? r.revision : null });
      setReview(null);
      router.refresh();
    } catch (err) {
      if (mine !== ask.current) return;
      const message = err instanceof Error ? err.message : String(err);
      setInstalling(false);
      // Stale or taken since the review: review it again as it stands now
      // (a fresh plan to read and tick), and say why.
      if ((err as { status?: number }).status === 409 || (err as { status?: number }).status === 422) {
        const again = ask.current + 1;
        await check(file, reviewed);
        // Unless that review was itself overtaken (another file, closed).
        if (ask.current === again) setError(message);
        return;
      }
      setError(message);
    } finally {
      if (mine === ask.current) setBusy(false);
      setInstalling(false);
    }
  };

  const close = () => {
    if (installing) return;
    ask.current++;
    setOpen(false);
    setBusy(false);
    setReviewed({ as: "", overwrite: false });
    setFile(null);
    setReview(null);
    setAs("");
    setOverwrite(false);
    setAck(false);
    setError(null);
    setDone(null);
  };

  // The project's skills need write; the team library is the team's
  // instructions, for someone who sees every project (the route's own rules).
  if (!mayWrite || (!workspace && (!mayInstruct || !accountWide))) return null;

  const group = (level: Level) => review?.findings.filter((f) => f.level === level) ?? [];
  const blocks = group("block");
  const confirms = group("confirm");
  const infos = group("info");
  const nameTaken = !!review?.clash;
  const newName = as.trim();
  // A name typed but not reviewed yet holds Install: it would go in under the reviewed one.
  const canInstall = !!review && !busy && !review.blocking && review.installable && (confirms.length === 0 || ack) && newName === reviewed.as;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={buttonVariants({ variant: "secondary", size: "md" })}>
        {$t("components.import-skill.button")}
      </button>
      <Dialog open={open} onOpenChange={(o) => !o && close()}>
        <DialogContent hideClose aria-describedby={undefined} className="top-[8vh] max-h-[86dvh] translate-y-0 rounded-xl" size="lg">
          <header className="border-b border-line-faint px-5 py-4">
            <DialogTitle className="font-cal text-base font-semibold text-fg">
              {workspace ? $t("components.import-skill.titleProject", { workspace }) : $t("components.import-skill.titleLibrary")}
            </DialogTitle>
            <p className="mt-0.5 text-xs text-fg-muted">{$t("components.import-skill.intro")}</p>
          </header>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
            {done ? (
              <p className="text-fg" data-testid="skill-installed">
                {$rich("components.import-skill.installed", { name: done.name, dir: done.dir, n: done.written.length, code: (c) => <span className="font-mono">{c}</span> })}
                {done.revision && <> {$t("components.import-skill.inHistory")}</>}
              </p>
            ) : (
              <>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOver(true);
                  }}
                  onDragLeave={() => setOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOver(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f && !installing) choose(f);
                  }}
                  className={cn("flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong bg-sunken px-4 py-5 text-center transition-shadow", over && "ring-2 ring-focus")}
                >
                  <Upload className="size-5 text-fg-muted" aria-hidden />
                  <p className="text-xs text-fg-secondary">{file ? file.name : $t("components.import-skill.drop")}</p>
                  <button type="button" onClick={picker.open} disabled={installing} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                    {file ? $t("components.import-skill.another") : $t("components.import-skill.choose")}
                  </button>
                  {picker.input}
                </div>

                {busy && !review && <p className="text-xs text-fg-muted">{$t("components.import-skill.reviewing")}</p>}

                {/* A review refused (a skill with no name it can use, a name to change): name it and review again. */}
                {!review && !busy && file && error && (
                  <NameField value={as} onChange={setAs} busy={busy} placeholder="my-skill" disabled={busy || !NAME.test(newName)} onUse={() => void check(file, { as: newName, overwrite: false })} />
                )}

                {review && (
                  <div className="space-y-4" data-testid="skill-review">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-fg">{review.name}</span>
                      <Tag>{labelOf(SKILL_SOURCE_LABEL, review.source)}</Tag>
                      <span className="text-xs text-fg-muted">→ <span className="font-mono">{review.dir}</span></span>
                    </div>

                    {blocks.length > 0 && (
                      <FindingGroup tone="bad" title={$t("components.import-skill.blockTitle")} hint={$t("components.import-skill.blockHint")} items={blocks} />
                    )}
                    {confirms.length > 0 && (
                      <FindingGroup tone="warn" title={$t("components.import-skill.confirmTitle")} hint={withLearnMore($t("components.import-skill.confirmHint"), "checks#skill-safety-rules")} items={confirms} />
                    )}
                    {infos.length > 0 && <FindingGroup tone="info" title={$t("components.import-skill.infoTitle")} items={infos} />}
                    {review.findings.length === 0 && <p className="text-xs text-success">{$t("components.import-skill.clean")}</p>}

                    {review.conversion.length > 0 && (
                      <section>
                        <h3 className="text-xs font-medium text-fg-secondary">{$t("components.import-skill.conversionTitle")}</h3>
                        <ul className="mt-1 space-y-1 text-xs text-fg-tertiary">
                          {review.conversion.map((c, i) => (
                            <li key={i}>
                              <span className="font-mono text-fg-secondary">{c.file}</span>: {c.change} — {c.reason}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    <section>
                      <h3 className="text-xs font-medium text-fg-secondary">{$t("components.import-skill.filesTitle", { n: review.files.length })}</h3>
                      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto font-mono text-xs text-fg-tertiary">
                        {review.files.map((f) => (
                          <li key={f.path} className="flex justify-between gap-3">
                            <span className="truncate">{f.path}</span>
                            <span className="shrink-0 tabular-nums">{$t("components.import-skill.bytes", { n: f.bytes })}</span>
                          </li>
                        ))}
                      </ul>
                    </section>

                    {(review.plan.overwrite.length > 0 || review.plan.keep.length > 0) && (
                      <section className="space-y-1 text-xs">
                        {review.plan.overwrite.length > 0 && <PathList title={$t("components.import-skill.replaces", { n: review.plan.overwrite.length })} paths={review.plan.overwrite} />}
                        {review.plan.keep.length > 0 && <PathList title={reviewed.overwrite ? $t("components.import-skill.keeps", { n: review.plan.keep.length }) : $t("components.import-skill.keepsUnreviewed", { n: review.plan.keep.length })} paths={review.plan.keep} />}
                        {review.plan.unchanged.length > 0 && <p className="text-fg-muted">{$t("components.import-skill.unchanged", { n: review.plan.unchanged.length })}</p>}
                      </section>
                    )}

                    {(nameTaken || (!review.installable && !review.blocking)) && (
                      <section className="space-y-2 rounded-md border border-line bg-sunken px-3 py-3">
                        <p className="text-xs text-fg-secondary">
                          {review.clash?.otherSkill
                            ? $t("components.import-skill.takenElsewhere", { name: review.name, where: review.clash.otherSkill })
                            : review.clash
                              ? $t("components.import-skill.takenHere", { name: review.name, dir: review.dir })
                              : review.refusal}
                        </p>
                        <NameField
                          value={as}
                          onChange={setAs}
                          busy={busy}
                          placeholder={`${review.name}-2`}
                          disabled={busy || !NAME.test(newName) || !file}
                          onUse={() => {
                            setOverwrite(false);
                            if (file) void check(file, { as: newName, overwrite: false });
                          }}
                        />
                        {review.clash?.folder && !review.clash.otherSkill && (
                          <label className="flex items-center gap-2 text-xs text-fg-secondary">
                            <Checkbox
                              checked={overwrite}
                              disabled={busy}
                              onCheckedChange={(c: boolean) => {
                                setOverwrite(c);
                                if (file) void check(file, { as: newName && NAME.test(newName) ? newName : "", overwrite: c });
                              }}
                            />
                            {$t("components.import-skill.overwrite", { n: review.plan.overwrite.length })}
                          </label>
                        )}
                      </section>
                    )}

                    {/* Why an overwrite would not go through (the name panel says the rest). */}
                    {review.refusal && !review.installable && blocks.length === 0 && review.clash?.folder && reviewed.overwrite && <p className="text-xs text-warning">{review.refusal}</p>}

                    {confirms.length > 0 && !review.blocking && (
                      <label className="flex items-center gap-2 text-xs text-fg">
                        <Checkbox checked={ack} disabled={busy} onCheckedChange={(c: boolean) => setAck(c)} />
                        {$t("components.import-skill.ack")}
                      </label>
                    )}
                  </div>
                )}
              </>
            )}
            {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">{error}</p>}
          </div>

          <footer className="flex justify-end gap-2 border-t border-line-faint px-5 py-3">
            <button type="button" onClick={close} disabled={installing} className={buttonVariants({ variant: "secondary", size: "md" })}>
              {done ? $t("components.import-skill.close") : $t("components.import-skill.cancel")}
            </button>
            {!done && (
              <button type="button" onClick={install} disabled={!canInstall} className={buttonVariants({ variant: "primary", size: "md" })}>
                {installing ? $t("components.import-skill.installing") : busy && review ? $t("components.import-skill.reviewing") : review?.blocking ? $t("components.import-skill.cannotInstall") : $t("components.import-skill.install")}
              </button>
            )}
          </footer>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Paths in the skill's folder under a heading: what an overwrite replaces or keeps. */
function PathList({ title, paths }: { title: string; paths: string[] }) {
  return (
    <div>
      <h3 className="font-medium text-fg-secondary">{title}</h3>
      <ul className="mt-0.5 max-h-28 space-y-0.5 overflow-y-auto font-mono text-fg-tertiary">
        {paths.map((p) => (
          <li key={p} className="truncate">{p}</li>
        ))}
      </ul>
    </div>
  );
}

/** A new name for the skill, and the button that reviews it again under it. */
function NameField({ value, onChange, busy, placeholder, disabled, onUse }: { value: string; onChange: (v: string) => void; busy: boolean; placeholder: string; disabled: boolean; onUse: () => void }) {
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <label className={labelClass} htmlFor="skill-as">
          {$t("components.import-skill.newName")}
        </label>
        <Input id="skill-as" value={value} disabled={busy} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="mt-1 w-full font-mono" />
      </div>
      <button type="button" disabled={disabled} onClick={onUse} className={buttonVariants({ variant: "secondary", size: "md" })}>
        {$t("components.import-skill.useName")}
      </button>
    </div>
  );
}

function FindingGroup({ tone, title, hint, items }: { tone: "bad" | "warn" | "info"; title: string; hint?: ReactNode; items: Finding[] }) {
  return (
    <section>
      <div className="flex items-center gap-2">
        <Chip tone={tone}>{title}</Chip>
        <span className="text-xs text-fg-muted">{$t("components.import-skill.count", { n: items.length })}</span>
      </div>
      {hint && <p className="mt-1 text-xs text-fg-muted">{hint}</p>}
      <ul className="mt-2 space-y-1.5">
        {items.map((f, i) => (
          <li key={i} className="text-xs text-fg-secondary">
            <span className="text-fg">{f.message}</span>
            <span className="ms-2 font-mono text-fg-muted">
              {f.file}
              {f.line ? `:${f.line}` : ""} · {f.rule}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
