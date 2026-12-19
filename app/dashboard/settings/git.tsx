"use client";

// Team settings → Git (FOL-767): the team's GitHub and GitLab connections.
// Connecting sends the browser to GitHub or GitLab; it comes back here with a
// sealed `#connect=` value, which this card posts as the signed-in person to
// finish (POST /v1/repos/connections/confirm). The same routes as
// `foldrun team git`.

import { CopyField } from "@/components/copy-field";
import { dashboardJson } from "@/components/dashboard-response";
import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { SettingsCard, Callout, EmptyState, Chip } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { GitBranch } from "lucide-react";
import { LocalTime } from "@/components/local-time";

export interface ConnectionView {
  id: string;
  provider: "github" | "gitlab";
  host: string;
  account: string | null;
  accountType: string | null;
  createdAt: string;
  suspendedAt: string | null;
  reconnectNeeded?: boolean;
}

interface Choice {
  id: string;
  account: string | null;
  accountType: string | null;
}

const NAME = { github: "GitHub", gitlab: "GitLab" } as const;

/** What the callback's `#error=` words mean, in the reader's language. */
const errorText = (code: string) =>
  ({
    denied: $t("settings.git.errorDenied"),
    not_visible: $t("settings.git.errorNotVisible"),
    not_admin: $t("settings.git.errorNotAdmin"),
    none: $t("settings.git.errorNone"),
    not_offered: $t("settings.git.errorNotOffered"),
    busy: $t("settings.git.errorBusy"),
  })[code] ?? $t("settings.git.errorOther");

export function GitConnections({ manage }: { manage: boolean }) {
  const [ask, dialog] = useConfirm();
  const [state, setState] = useState<{ connections: ConnectionView[]; offered: { github: boolean; gitlab: boolean } } | null>(null);
  const [builtin, setBuiltin] = useState<{ cloneUrl: string; bytes: number } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [choices, setChoices] = useState<{ pending: string; list: Choice[] } | null>(null);

  const load = () =>
    fetch("/v1/repos/connections")
      .then(async (res) => {
        if (!res.ok) return setError($t("settings.git.couldNotLoad"));
        setState(await dashboardJson(res, "POST"));
      })
      .catch(() => setError($t("settings.git.couldNotLoad")));

  const confirmPending = async (pending: string, installationId?: string) => {
    setBusy("confirm");
    setError("");
    try {
      const res = await fetch("/v1/repos/connections/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pending, ...(installationId ? { installationId } : {}) }),
      });
      const b = (await dashboardJson(res, "POST").catch(() => ({}))) as { choose?: Choice[]; error?: string; connection?: ConnectionView };
      if (!res.ok) return setError(b.error ?? $t("settings.git.couldNotConnect"));
      if (b.choose) return setChoices({ pending, list: b.choose });
      setChoices(null);
      setNotice($t("settings.git.connected", { account: b.connection?.account ?? "" }));
      await load();
    } catch {
      setError($t("settings.git.couldNotConnect"));
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    // Back from GitHub or GitLab: the fragment never reached a server; read it once and clear it. A pending
    // connection is confirmed at once, never behind the list (it reloads the list itself); a notice or an
    // error is shown once the list has answered, so no state is set in the effect's own body.
    void fetch("/v1/organization/repo").then(async res => { setBuiltin(res.ok ? await res.json() : null); }).catch(() => setError($t("settings.git.couldNotLoad")));
    const h = new URLSearchParams(window.location.hash.slice(1));
    if (["connect", "requested", "error"].some((key) => h.has(key))) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    const pending = h.get("connect");
    if (pending) void Promise.resolve(pending).then((p) => confirmPending(p));
    void load().then(() => {
      if (pending) return;
      if (h.get("requested")) setNotice($t("settings.git.requested"));
      else if (h.get("error")) setError(errorText(h.get("error")!));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async (provider: "github" | "gitlab", existing = false) => {
    setBusy(`connect ${provider}`);
    setError("");
    try {
      const res = await fetch("/v1/repos/connections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider, ...(existing ? { existing: true } : {}) }),
      });
      const b = (await dashboardJson(res, "POST").catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !b.url) {
        setBusy("");
        return setError(b.error ?? $t("settings.git.couldNotConnect"));
      }
      window.location.assign(b.url);
    } catch {
      setBusy("");
      setError($t("settings.git.couldNotConnect"));
    }
  };

  const disconnect = async (c: ConnectionView) => {
    const ok = await ask({
      title: $t("settings.git.disconnectTitle", { account: c.account ?? NAME[c.provider] }),
      body: c.provider === "github" ? $t("settings.git.disconnectBodyGithub") : $t("settings.git.disconnectBodyGitlab"),
      confirmLabel: $t("settings.git.disconnect"),
    });
    if (!ok) return;
    setBusy(c.id);
    setError("");
    try {
      const res = await fetch(`/v1/repos/connections/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const b = (await dashboardJson(res, "POST").catch(() => ({}))) as { error?: string };
        setError(b.error ?? $t("settings.git.couldNotDisconnect"));
      }
      await load();
    } catch {
      setError($t("settings.git.couldNotDisconnect"));
    } finally {
      setBusy("");
    }
  };

  const offered = state?.offered ?? { github: false, gitlab: false };
  const none = state && !offered.github && !offered.gitlab;
  return (
    <SettingsCard id="git" title={$t("settings.git.title")} description={withLearnMore($t("settings.git.description"), "repositories")}>
      {dialog}
      <div className="space-y-4">
        {builtin && <div className="space-y-2">
          <h3 className="font-medium">{$t("settings.git.builtin")}</h3>
          <p>{$t("settings.git.bundleBytes", { n: builtin.bytes })}</p>
          <CopyField label={$t("settings.git.cloneUrl")} value={builtin.cloneUrl} />
          <CopyField label={$t("settings.git.cloneCommand")} value={`git clone ${builtin.cloneUrl}`} />
        </div>}
        {notice && (
          <Callout role="status" tone="success" title={notice} className="px-4 py-3">
            {null}
          </Callout>
        )}
        {error && (
          <Callout role="alert" tone="danger" title={$t("settings.git.problem")} className="px-4 py-3">
            {error}
          </Callout>
        )}
        {choices && (
          <div className="space-y-2">
            <p className="text-sm text-fg">{$t("settings.git.chooseInstallation")}</p>
            <ul className="space-y-2">
              {choices.list.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-4 text-sm">
                  <span className="truncate font-mono text-fg">{c.account ?? c.id}</span>
                  <Button size="sm" variant="secondary" disabled={busy !== ""} onClick={() => void confirmPending(choices.pending, c.id)}>
                    {$t("settings.git.useThis")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!state && !error && <p className="text-sm text-fg-muted">{$t("settings.git.loading")}</p>}
        {none && <p className="text-sm text-fg-tertiary">{$t("settings.git.notSetUp")}</p>}
        {state && state.connections.length === 0 && !none && <EmptyState compact bare icon={<GitBranch />} title={$t("settings.git.noneYet")} description={$t("settings.git.noneYetBody")} />}
        {state && state.connections.length > 0 && (
          <ul className="space-y-2">
            {state.connections.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-4 text-sm">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 truncate text-fg">
                    <span>{NAME[c.provider]}</span>
                    <span className="font-mono">{c.account ?? c.id}</span>
                    {c.provider === "gitlab" && c.host !== "gitlab.com" && <span className="text-fg-tertiary">({c.host})</span>}
                    {c.reconnectNeeded && <Chip tone="warn">{$t("settings.git.reconnectNeeded")}</Chip>}
                    {c.suspendedAt && <Chip tone="warn">{$t("settings.git.suspended")}</Chip>}
                  </p>
                  <p className="text-xs text-fg-tertiary">
                    {$t("settings.git.connectedOn")} <LocalTime iso={c.createdAt} />
                  </p>
                </div>
                {manage && (
                  <Button size="sm" variant="secondary" disabled={busy !== ""} onClick={() => void disconnect(c)}>
                    {busy === c.id ? $t("settings.git.disconnecting") : $t("settings.git.disconnect")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {manage && state && (offered.github || offered.gitlab) && (
          <div className="flex flex-wrap gap-2">
            {offered.github && (
              <>
                <Button size="sm" disabled={busy !== ""} onClick={() => void connect("github")}>
                  {$t("settings.git.connectGithub")}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void connect("github", true)}>
                  {$t("settings.git.useExisting")}
                </Button>
              </>
            )}
            {offered.gitlab && (
              <Button size="sm" disabled={busy !== ""} onClick={() => void connect("gitlab")}>
                {$t("settings.git.connectGitlab")}
              </Button>
            )}
          </div>
        )}
        {!manage && <p className="text-xs text-fg-tertiary">{$t("settings.git.adminsConnect")}</p>}
      </div>
    </SettingsCard>
  );
}
