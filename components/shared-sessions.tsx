"use client";

// "Shared sessions" on the team overview (FOL-688): every shared session the
// person can read, in every team they are in (GET /v1/me/shared), the most
// recently active first, with who is running a turn and what others did since
// they last looked. One in this team opens its project's Runs page, where the
// live chat is; one in another team switches the dashboard to that team first
// (POST /v1/auth/session, as the account menu does), then opens it. Nothing is
// shown when there is none.

import { $el, $rich, $t } from "@/i18n";
import { useEffect, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Count, Panel } from "@foldrun/ui/react/page";
import { Toast } from "@foldrun/ui/react/toast";
import { LocalTime } from "@/components/local-time";
import { WithEmails } from "@/components/email";
import { ACCOUNT_CHANNEL } from "@/components/open-organization";
import type { SharedOverviewView } from "@/server/shared-agent";

const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

type SharedSession = Omit<SharedOverviewView, "team"> & { organization: string };

export function SharedSessions() {
  const [sessions, setSessions] = useState<SharedSession[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void fetch("/v1/me/shared", { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { sessions?: SharedSession[] } | null) => live && setSessions(Array.isArray(b?.sessions) ? b!.sessions : []))
      .catch(() => live && setSessions([]));
    return () => {
      live = false;
    };
  }, []);

  if (!sessions?.length) return null;

  const runsOf = (s: SharedSession) => `/dashboard/${encodeURIComponent(s.project)}/runs`;
  const open = async (s: SharedSession) => {
    if (s.current) {
      window.location.assign(new URL(runsOf(s), window.location.origin).href);
      return;
    }
    const res = await fetch("/v1/auth/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organization: s.organization }) }).catch(() => null);
    if (!res?.ok) {
      setFailed(true);
      return;
    }
    if (typeof BroadcastChannel !== "undefined") new BroadcastChannel(ACCOUNT_CHANNEL).postMessage("moved");
    window.location.assign(new URL(runsOf(s), window.location.origin).href);
  };

  return (
    <>
      {failed && <Toast onDone={() => setFailed(false)}>{$t("components.shared-sessions.switchFailed")}</Toast>}
      <Panel title={$t("components.shared-sessions.title")} description={$t("components.shared-sessions.description")} className="mt-8">
        <ul className="divide-y divide-border">
          {sessions.map((s) => (
            <li key={`${s.organization}/${s.project}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="font-medium">
                  {s.current ? s.project : $t("components.shared-sessions.inTeam", { project: s.project, team: s.organization })}
                  {s.unseen > 0 && (
                    <Count tone="strong" className="ms-2">
                      {$t("components.shared-sessions.new", { n: s.unseen })}
                    </Count>
                  )}
                </p>
                <p className="text-xs text-fg-muted">
                  {s.busy
                    ? $rich("components.shared-sessions.busy", { who: $el(<WithEmails text={s.busy.mine ? $t("components.shared-sessions.youName") : s.busy.by} />) })
                    : s.unseen > 0 && s.unseenBy.length
                      ? $rich("components.shared-sessions.newBy", { who: $el(<WithEmails text={s.unseenBy.join(", ")} />) })
                      : s.lastAt
                        ? $rich("components.shared-sessions.last", { when: $el(<LocalTime iso={s.lastAt} options={WHEN} />) })
                        : $t("components.shared-sessions.quiet")}
                  {s.revision > 0 && <> · {$t("components.shared-sessions.revision", { revision: String(s.revision) })}</>}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void open(s)}>
                {s.current ? $t("components.shared-sessions.open") : $t("components.shared-sessions.switchOpen", { team: s.organization })}
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
