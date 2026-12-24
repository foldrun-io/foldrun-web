"use client";

// News to Telegram: a short form in place of a conversation. It writes the
// starter's files (POST …/assets, platform news-starter.ts) and hands back
// the same setup the assistant would, so both end on the Finish setup card.
// The bot token goes to the project's secrets alone, never with the form.
//
// What was typed is kept in the tab until the digest is made, so a trip to
// add credit does not lose it. The token is not part of that.

import { $t, currentLocale } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import Link from "@foldrun/ui/react/link";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Callout, Field } from "@foldrun/ui/react/page";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { TimezonePicker } from "@foldrun/ui/react/timezone-picker";
import { createFree } from "@/components/assistant-model";
import { postCreate } from "@/components/create";
import { askPreview } from "@/components/flow-preview-model";
import { refusalOf } from "@/components/refusal-model";
import { useCan } from "@/components/role";
import { useRunSupply } from "@/components/run-supply";
import { timezoneLabels, useDetectedTimeZone, useResolvedTimeZone } from "@/components/viewer-time";
import { saveValue } from "@/components/assistant-setup";
import type { SetupItem } from "@/components/assistant-setup-model";

const TOKEN = "TELEGRAM_BOT_TOKEN";
/** The project's name until the person types one. */
const PROJECT = "news";
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

export interface NewsMade {
  workspace: string;
  flow: string;
  setup: SetupItem[];
  /** What the assistant's chat says next. */
  note: string;
}

/** "08:00" as the page's language writes it. */
const clock = (time: string) =>
  new Intl.DateTimeFormat(currentLocale() === "fa" ? "fa-IR" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(new Date(`2000-01-01T${time}:00Z`));

export function NewsStarter({
  tenant,
  into,
  project: named,
  create,
  busy = false,
  onCancel,
  onMade,
}: {
  tenant: string;
  /** The project it is added to; null: one is created first. */
  into: string | null;
  /** The name already typed for that new project. */
  project?: string;
  create: (tenant: string, name: string) => Promise<{ status?: number; text: string } | null>;
  busy?: boolean;
  onCancel: () => void;
  onMade: (made: NewsMade) => void;
}) {
  const allowed = useCan(into === null ? "project:manage" : "project:write");
  const maySave = useCan("secrets:write");
  const mayRun = useCan("run:start");
  // Said before the form is filled in, not after.
  const supply = useRunSupply();
  const refusal = supply && refusalOf({ status: 402, tenant, supply });
  const viewerZone = useResolvedTimeZone();
  const detected = useDetectedTimeZone();
  const [draft] = useState(() => readDraft(tenant));
  const [project, setProject] = useState(named ?? draft.project);
  const [sites, setSites] = useState(draft.sites);
  const [keywords, setKeywords] = useState(draft.keywords);
  const [times, setTimes] = useState(draft.times);
  const [zone, setZone] = useState(draft.zone);
  const [token, setToken] = useState("");
  const [sending, setSending] = useState<"create" | "preview" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A project made by a try whose files were then refused is used again.
  const created = useRef<string | null>(null);
  const timezone = zone ?? viewerZone;

  useEffect(() => writeDraft(tenant, { project, sites, keywords, times, zone }), [tenant, project, sites, keywords, times, zone]);

  /** `preview`: the person pressed the button that says it starts one. */
  const submit = async (preview: boolean) => {
    setSending(preview ? "preview" : "create");
    setError(null);
    try {
      let workspace = into ?? project.trim();
      if (into === null && created.current !== workspace) {
        if (workspace === PROJECT) {
          // Nobody chose this name, so nobody is asked for another.
          const made = await createFree(workspace, (name) => create(tenant, name));
          if ("refused" in made) throw new Error(made.refused);
          workspace = made.name;
          setProject(workspace);
        } else {
          const refused = await create(tenant, workspace);
          if (refused) throw new Error(refused.text);
        }
        created.current = workspace;
      }
      const flow = await writeFiles(tenant, workspace, { sites, keywords, times, timezone });
      const when = new Intl.ListFormat(currentLocale(), { type: "conjunction" }).format([...times].sort().map(clock));
      const notes = [$t("components.news-starter.made", { times: when, timezone })];
      const value = token.trim();
      if (value) {
        // The files are in: whatever happens to the token, the card is next.
        const refused = await saveValue(tenant, workspace, TOKEN, value, true);
        if (refused) notes.push(refused.status === 409 ? $t("components.news-starter.tokenKept") : $t("components.news-starter.tokenNotSaved", { reason: refused.text }));
      }
      notes.push(preview ? $t("first-result.form.previewNote") : $t("components.news-starter.pressStart"));
      if (preview) askPreview(tenant, workspace, flow);
      writeDraft(tenant, null);
      onMade({ workspace, flow, setup: [{ name: TOKEN, label: $t("components.news-starter.token"), how: $t("components.news-starter.tokenHow") }], note: notes.join("\n\n") });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSending(null);
    }
  };

  const ready = allowed && !busy && !sending && Boolean(sites.trim()) && times.length > 0 && (into !== null || Boolean(project.trim()));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit(mayRun);
      }}
      aria-label={$t("components.news-starter.title")}
      className="space-y-4"
    >
      <div>
        <h3 className="text-sm font-medium text-fg">{$t("components.news-starter.title")}</h3>
        <p className="text-xs text-fg-muted">{$t("components.news-starter.about")}</p>
      </div>
      {refusal && (
        <Callout
          size="sm"
          tone="warning"
          role="alert"
          actions={
            refusal.fix && (
              <Link href={refusal.fix.href} className={buttonVariants({ size: "xs" })}>
                {refusal.fix.label}
              </Link>
            )
          }
        >
          {refusal.text}
        </Callout>
      )}
      <Field label={$t("components.news-starter.sites")} hint={$t("components.news-starter.sitesHint")} htmlFor="news-sites">
        <Textarea id="news-sites" dir="ltr" rows={4} value={sites} spellCheck={false} placeholder="https://example.com" onChange={(e) => setSites(e.target.value)} />
      </Field>
      <Field label={$t("components.news-starter.keywords")} hint={$t("components.news-starter.keywordsHint")} htmlFor="news-keywords">
        <Textarea id="news-keywords" dir="auto" rows={2} value={keywords} onChange={(e) => setKeywords(e.target.value)} />
      </Field>
      <Field label={$t("components.news-starter.times")} htmlFor="news-times">
        <MultiSelect
          id="news-times"
          value={times}
          options={HOURS}
          max={6}
          onChange={setTimes}
          label={$t("components.news-starter.times")}
          optionLabel={clock}
          chipLabel={clock}
          removeLabel={(t) => $t("settings.webhook-subscriptions.removeChoice", { name: clock(t) })}
        />
      </Field>
      <Field label={$t("components.news-starter.timezone")} htmlFor="news-timezone">
        <TimezonePicker id="news-timezone" value={timezone} suggested={detected} onChange={setZone} locale={currentLocale()} labels={timezoneLabels()} />
      </Field>
      {maySave && (
        <Field label={$t("components.news-starter.token")} hint={$t("components.news-starter.tokenHint")} htmlFor="news-token">
          <Input id="news-token" type="password" autoComplete="off" spellCheck={false} dir="ltr" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
      )}
      {into === null && (
        <Field label={$t("components.assistant.workspaceName")} hint={$t("components.assistant.lowerCaseLettersDigitsAndDashes")} htmlFor="news-project">
          <Input id="news-project" dir="ltr" value={project} spellCheck={false} onChange={(e) => setProject(e.target.value.toLowerCase())} />
        </Field>
      )}
      {error && (
        <Callout size="sm" tone="danger" role="alert">
          {error}
        </Callout>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="md" disabled={Boolean(sending)} onClick={onCancel}>
          {$t("components.create.cancel")}
        </Button>
        <Button variant={mayRun ? "secondary" : "primary"} size="md" disabled={!ready} onClick={() => void submit(false)}>
          {sending === "create" ? $t("components.create.creating") : $t("first-result.form.createOnly")}
        </Button>
        {mayRun && (
          <Button type="submit" variant="primary" size="md" disabled={!ready}>
            {sending === "preview" ? $t("components.create.creating") : $t("first-result.form.createAndPreview")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** The starter's files under the first free name: news, news-2, … */
async function writeFiles(tenant: string, workspace: string, options: { sites: string; keywords: string; times: string[]; timezone: string }): Promise<string> {
  const endpoint = `/v1/projects/${encodeURIComponent(workspace)}/assets`;
  for (let n = 1; ; n++) {
    const flow = n === 1 ? "news" : `news-${n}`;
    try {
      await postCreate(endpoint, tenant, flow, { kind: "flows", template: "news-to-telegram", options });
      return flow;
    } catch (err) {
      if ((err as { status?: number }).status !== 409 || n === 9) throw err;
    }
  }
}

interface Draft {
  project: string;
  sites: string;
  keywords: string;
  times: string[];
  zone: string | null;
}

const draftKey = (tenant: string) => `foldrun.news-starter.${tenant}`;

function readDraft(tenant: string): Draft {
  let kept: Partial<Draft> = {};
  try {
    kept = (JSON.parse(sessionStorage.getItem(draftKey(tenant)) ?? "{}") ?? {}) as Partial<Draft>;
  } catch {
    // no storage, or not ours: an empty form
  }
  const text = (v: unknown, or: string) => (typeof v === "string" ? v : or);
  return {
    project: text(kept.project, PROJECT),
    sites: text(kept.sites, ""),
    keywords: text(kept.keywords, ""),
    times: Array.isArray(kept.times) ? kept.times.filter((t) => HOURS.includes(t)) : ["08:00", "18:00"],
    zone: typeof kept.zone === "string" ? kept.zone : null,
  };
}

function writeDraft(tenant: string, draft: Draft | null): void {
  try {
    if (draft) sessionStorage.setItem(draftKey(tenant), JSON.stringify(draft));
    else sessionStorage.removeItem(draftKey(tenant));
  } catch {
    // no storage: the form is only as long-lived as the page
  }
}
