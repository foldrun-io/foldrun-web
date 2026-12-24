"use client";

// News to Telegram: a short form in place of a conversation. It writes the
// starter's files (POST …/assets, platform news-starter.ts) and hands back
// the same setup the assistant would, so both end on the Finish setup card.
// The bot token goes to the project's secrets alone, never with the form.

import { $t, currentLocale } from "@/i18n";
import { useRef, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Callout, Field } from "@foldrun/ui/react/page";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { TimezonePicker } from "@foldrun/ui/react/timezone-picker";
import { postCreate } from "@/components/create";
import { useCan } from "@/components/role";
import { timezoneLabels, useDetectedTimeZone, useResolvedTimeZone } from "@/components/viewer-time";
import { saveValue } from "@/components/assistant-setup";
import type { SetupItem } from "@/components/assistant-setup-model";

const TOKEN = "TELEGRAM_BOT_TOKEN";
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
  create,
  busy = false,
  onCancel,
  onMade,
}: {
  tenant: string;
  /** The project it is added to; null: one is created first. */
  into: string | null;
  create: (tenant: string, name: string) => Promise<string | null>;
  busy?: boolean;
  onCancel: () => void;
  onMade: (made: NewsMade) => void;
}) {
  const allowed = useCan(into === null ? "project:manage" : "project:write");
  const maySave = useCan("secrets:write");
  const viewerZone = useResolvedTimeZone();
  const detected = useDetectedTimeZone();
  const [project, setProject] = useState("news");
  const [sites, setSites] = useState("");
  const [keywords, setKeywords] = useState("");
  const [times, setTimes] = useState(["08:00", "18:00"]);
  const [zone, setZone] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A project made by a try whose files were then refused is used again.
  const created = useRef<string | null>(null);
  const timezone = zone ?? viewerZone;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const workspace = into ?? project.trim();
      if (into === null && created.current !== workspace) {
        const refused = await create(tenant, workspace);
        if (refused) throw new Error(refused);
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
      notes.push($t("components.news-starter.pressStart"));
      onMade({ workspace, flow, setup: [{ name: TOKEN, label: $t("components.news-starter.token"), how: $t("components.news-starter.tokenHow") }], note: notes.join("\n\n") });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSending(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={$t("components.news-starter.title")} className="space-y-4">
      <div>
        <h3 className="text-sm font-medium text-fg">{$t("components.news-starter.title")}</h3>
        <p className="text-xs text-fg-muted">{$t("components.news-starter.about")}</p>
      </div>
      {into === null && (
        <Field label={$t("components.assistant.workspaceName")} hint={$t("components.assistant.lowerCaseLettersDigitsAndDashes")} htmlFor="news-project">
          <Input id="news-project" dir="ltr" value={project} spellCheck={false} onChange={(e) => setProject(e.target.value.toLowerCase())} />
        </Field>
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
      {error && (
        <Callout size="sm" tone="danger" role="alert">
          {error}
        </Callout>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="md" disabled={sending} onClick={onCancel}>
          {$t("components.create.cancel")}
        </Button>
        <Button type="submit" variant="primary" size="md" disabled={!allowed || busy || sending || !sites.trim() || !times.length || (into === null && !project.trim())}>
          {sending ? $t("components.create.creating") : $t("components.assistant.create")}
        </Button>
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
