"use client";

// The GitHub and GitLab accounts this person signs in with (FOL-767), and
// removing one. A link is made at sign-in (Continue with GitHub / GitLab and
// one emailed code); here it is only seen and taken away.

import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { LocalTime } from "@/components/local-time";

interface Row {
  provider: string;
  kind: "github" | "gitlab";
  host: string;
  subject: string;
  login: string | null;
  linkedAt: string;
}

const NAMES = { github: "GitHub", gitlab: "GitLab" } as const;

export function SignInList() {
  const [state, setState] = useState<{ identities: Row[]; keepsLast: boolean } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, confirmDialog] = useConfirm();

  const load = () =>
    fetch("/v1/auth/identities")
      .then(async (res) => {
        if (!res.ok) return setError($t("profile.sign-ins.couldNotLoad"));
        setState(await res.json());
      })
      .catch(() => setError($t("profile.sign-ins.couldNotLoad")));
  useEffect(() => {
    void load();
  }, []);

  const remove = async (r: Row) => {
    const name = r.kind === "gitlab" && r.host !== "gitlab.com" ? `${NAMES.gitlab} (${r.host})` : NAMES[r.kind];
    const ok = await confirm({
      title: $t("profile.sign-ins.removeTitle", { provider: name }),
      body: $t("profile.sign-ins.removeBody", { provider: name }),
      confirmLabel: $t("profile.sign-ins.remove"),
    });
    if (!ok) return;
    const key = `${r.provider} ${r.subject}`;
    setBusy(key);
    setError("");
    let res: Response;
    try {
      res = await fetch("/v1/auth/identities", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: r.provider, subject: r.subject }),
      });
    } catch {
      return setError($t("profile.sign-ins.couldNotRemove"));
    } finally {
      setBusy("");
    }
    if (!res.ok) {
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      return setError(b.error ?? $t("profile.sign-ins.couldNotRemove"));
    }
    await load();
  };

  if (!state) return <p className="text-sm text-fg-muted">{error || $t("profile.sign-ins.loading")}</p>;

  if (!state.identities.length) {
    return <p className="text-sm text-fg-tertiary">{$t("profile.sign-ins.none")}</p>;
  }

  const lastKept = state.keepsLast && state.identities.length === 1;
  return (
    <div className="space-y-3">
      {confirmDialog}
      <ul className="space-y-2">
        {state.identities.map((r) => {
          const key = `${r.provider} ${r.subject}`;
          return (
            <li key={key} className="flex items-center justify-between gap-4 text-sm">
              <div className="min-w-0">
                <p className="truncate text-fg">
                  {NAMES[r.kind]}
                  {r.login && <span className="ms-2 font-mono text-xs text-fg-secondary">{r.login}</span>}
                  {r.kind === "gitlab" && r.host !== "gitlab.com" && <span className="ms-2 text-xs text-fg-muted">{r.host}</span>}
                </p>
                <p className="text-xs text-fg-muted">
                  {$t("profile.sign-ins.linked")} <LocalTime iso={r.linkedAt} />
                </p>
              </div>
              <Button variant="secondary" size="sm" disabled={busy === key || lastKept} onClick={() => remove(r)}>
                {busy === key ? $t("profile.sign-ins.removing") : $t("profile.sign-ins.remove")}
              </Button>
            </li>
          );
        })}
      </ul>
      {lastKept && <p className="text-xs text-fg-muted">{$t("profile.sign-ins.lastKept")}</p>}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
