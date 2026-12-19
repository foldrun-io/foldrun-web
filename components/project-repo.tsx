"use client";

// A project's linked repository (FOL-767): which of the team's GitHub or
// GitLab connections, which repository, which branch. The same routes as
// `foldrun workspace repo` (/v1/projects/<ws>/repo). Each push deploy appears here with its commit and outcome.

import { WAITING_FOR_RUNS, RUN_WAIT_EXPIRED } from "../shared/repo-push-reasons";
import { dashboardJson } from "@/components/dashboard-response";
import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import Link from "@foldrun/ui/react/link";
import { Switch } from "@foldrun/ui/react/choice";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { SettingsCard, Field, Callout, Tag } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { WithEmails } from "@/components/email";
import { LocalTime } from "@/components/local-time";

interface RepoLinkView {
  connectionId: string;
  provider: "github" | "gitlab";
  repo: string;
  branch: string;
  path?: string;
  deployOnPush?: boolean;
  linkedBy: string;
  linkedAt: string;
}
interface PushDeploy {
  id: number;
  status: "queued" | "in_progress" | "superseded" | "failed" | "success" | "ignored";
  sha: string;
  pusher: string;
  landed?: boolean;
  createdAt: string;
  reason: string | null;
}
function refusalDetails(reason: string | null): { text: string; deletions: boolean } {
  if (!reason) return { text: "", deletions: false };
  if (reason === WAITING_FOR_RUNS) return { text: $t("components.project-repo.waitingForRuns"), deletions: false };
  if (reason === RUN_WAIT_EXPIRED) return { text: $t("components.project-repo.waitTimedOut"), deletions: false };
  try {
    const data = JSON.parse(reason);
    if (Array.isArray(data.removed)) {
      return { text: [$t("components.project-repo.reviewDeletions"), ...data.removed].join("\n"), deletions: true };
    }
    const issues = Array.isArray(data) ? data : data.issues;
    if (Array.isArray(issues) && issues.length) return { text: issues.map(i => `${i.where}: ${i.message}`).join("\n"), deletions: false };
    if (typeof data.error === "string") return { text: data.error, deletions: false };
  } catch { /* Provider and hook refusals may be plain text. */ }
  return { text: reason, deletions: false };
}
interface Conn {
  id: string;
  provider: "github" | "gitlab";
  account: string | null;
  host: string;
}
interface Repo {
  id: string;
  name: string;
  private: boolean;
  defaultBranch: string | null;
}

const NAME = { github: "GitHub", gitlab: "GitLab" } as const;

export function ProjectRepo({ workspace, canEdit, gitHref, builtinEnabled }: { builtinEnabled: boolean; workspace: string; canEdit: boolean; gitHref: string }) {
  const [ask, dialog] = useConfirm();
  const [link, setLink] = useState<RepoLinkView | null | undefined>(undefined);
  const [conns, setConns] = useState<Conn[]>([]);
  const [conn, setConn] = useState("");
  const [q, setQ] = useState("");
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [repo, setRepo] = useState<Repo | null>(null);
  const [branch, setBranch] = useState("");
  const [folder, setFolder] = useState("");
  const [automatic, setAutomatic] = useState(true);
  const [deploys, setDeploys] = useState<PushDeploy[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const api = `/v1/projects/${encodeURIComponent(workspace)}/repo`;

  // The link and the connections, fetched — no state set here, so the mount effect sets it only when the answer comes.
  const fetchAll = async (): Promise<{ link: RepoLinkView | null; conns: Conn[] | null } | { error: string }> => {
    try {
      const [l, c] = await Promise.all([fetch(api), fetch("/v1/repos/connections")]);
      if (!l.ok) return { error: $t("components.project-repo.couldNotLoad") };
      const link = ((await l.json()) as { link: RepoLinkView | null }).link;
      // A connections answer that cannot be read leaves the link standing: the card still shows and unlinks it.
      const conns = c.ok ? await dashboardJson(c).then((b: { connections: Conn[] }) => b.connections, () => null) : null;
      return { link, conns };
    } catch {
      return { error: $t("components.project-repo.couldNotLoad") };
    }
  };
  const apply = (r: Awaited<ReturnType<typeof fetchAll>>) => {
    if ("error" in r) return setError(r.error);
    setLink(r.link);
    if (r.conns) {
      const list = r.conns;
      setConns(list);
      setConn((now) => now || list[0]?.id || "");
    }
  };
  useEffect(() => {
    let live = true;
    void fetchAll().then((r) => live && apply(r));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (link === undefined) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const res = await fetch(api + "/deploys", { signal: controller.signal });
        if (res.ok) {
          const data = await res.json();
          if (!controller.signal.aborted) setDeploys(data.deploys);
        }
      } catch { /* The next poll retries. */ }
    }
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [api, link]);

  const changePush = async () => {
    if (!link) return;
    setBusy("save");
    try {
      const res = await fetch(api, { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ deployOnPush: link.deployOnPush === false }) });
      const data = await res.json();
      if (!res.ok) return setError(data.error);
      setLink(data.link);
    } catch { setError($t("components.project-repo.couldNotLink")); }
    finally { setBusy(""); }
  };
  const retry = async (job: PushDeploy) => {
    const details = refusalDetails(job.reason);
    const confirmDeletes = details.deletions;
    if (!await ask({ title: $t("components.project-repo.deployCommit"), body: confirmDeletes ? details.text : job.sha, confirmLabel: $t("components.project-repo.deployCommit") })) return;
    setBusy("retry");
    try {
      const res = await fetch(api + "/deploys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: job.id, confirmDeletes }) });
      const data = await res.json();
      if (!res.ok) return setError(data.error);
      setDeploys(current => [data.deploy, ...current].slice(0,30));
    } catch { setError($t("components.project-repo.couldNotLoad")); }
    finally { setBusy(""); }
  };

  const search = async () => {
    if (!conn) return;
    setBusy("search");
    setError("");
    try {
      const res = await fetch(`/v1/repos/connections/${encodeURIComponent(conn)}/repos?q=${encodeURIComponent(q)}`);
      const b = (await res.json().catch(() => ({}))) as { repos?: Repo[]; error?: string };
      if (!res.ok) return setError(b.error ?? $t("components.project-repo.couldNotList"));
      setRepos(b.repos ?? []);
    } catch {
      setError($t("components.project-repo.couldNotList"));
    } finally {
      setBusy("");
    }
  };

  const save = async () => {
    if (!repo) return;
    setBusy("save");
    setError("");
    try {
      const res = await fetch(api, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connectionId: conn, repo: repo.name, path: folder, deployOnPush: automatic, ...(branch.trim() ? { branch: branch.trim() } : {}) }),
      });
      const b = (await res.json().catch(() => ({}))) as { link?: RepoLinkView; error?: string };
      if (!res.ok) return setError(b.error ?? $t("components.project-repo.couldNotLink"));
      setLink(b.link ?? null);
      setRepo(null);
      setRepos(null);
      setBranch("");
    } catch {
      setError($t("components.project-repo.couldNotLink"));
    } finally {
      setBusy("");
    }
  };

  const unlink = async () => {
    const ok = await ask({ title: $t("components.project-repo.unlinkTitle"), body: $t("components.project-repo.unlinkBody"), confirmLabel: $t("components.project-repo.unlink") });
    if (!ok) return;
    setBusy("unlink");
    setError("");
    try {
      const res = await fetch(api, { method: "DELETE" });
      if (!res.ok) return setError($t("components.project-repo.couldNotUnlink"));
      setLink(null);
    } catch {
      setError($t("components.project-repo.couldNotUnlink"));
    } finally {
      setBusy("");
    }
  };

  return (
    <SettingsCard
      id="repository"
      title={$t("components.project-repo.title")}
      description={withLearnMore($t("components.project-repo.description"), "repositories")}
      footer={
        link && canEdit ? (
          <Button variant="secondary" disabled={busy !== ""} onClick={() => void unlink()}>
            {$t("components.project-repo.unlink")}
          </Button>
        ) : undefined
      }
    >
      {dialog}
      <div className="space-y-3">
        {error && (
          <Callout role="alert" tone="danger" title={$t("components.project-repo.problem")} className="px-4 py-3">
            {error}
          </Callout>
        )}
        {link === undefined && !error && <p className="text-sm text-fg-muted">{$t("components.project-repo.loading")}</p>}
        {link && (
          <div className="rounded-md border border-line bg-sunken px-3 py-2 text-sm">
            <p className="flex flex-wrap items-baseline gap-2">
              <span className="text-fg-muted">{NAME[link.provider]}</span>
              <code className="font-mono text-fg">{link.repo}</code>
              <Tag mono>{link.branch}</Tag>
              {link.path && <code>{link.path}</code>}
            </p>
            <p className="mt-1 text-xs text-fg-tertiary">
              {$t("components.project-repo.linkedOn")} <LocalTime iso={link.linkedAt} />
            </p>
            <label><Switch checked={link.deployOnPush !== false} disabled={!canEdit || !!busy} onCheckedChange={() => void changePush()} aria-label={$t("components.project-repo.deployOnPush")} /> {$t("components.project-repo.deployOnPush")}</label>

          </div>
        )}
        {builtinEnabled && link === null && <p>{$t("components.project-repo.builtinFolder", { folder: `projects/${workspace}/` })}</p>}
        {deploys.length > 0 && <h3 className="mt-3 font-medium">{$t("components.project-repo.recentDeploys")}</h3>}
        {deploys.length > 0 && <ul>{deploys.map(job => <li key={job.id} className="my-2">
          {job.landed ? $t("components.project-repo.land") : $t("components.project-repo.push")} · <code>{job.sha.slice(0,12)}</code> · <WithEmails text={job.pusher} /> · <LocalTime iso={job.createdAt} /> · {{
            queued: $t("components.project-repo.queued"), in_progress: $t("components.project-repo.running"),
            ignored: $t("components.project-repo.deletedBranch"), success: $t("components.project-repo.success"), failed: $t("components.project-repo.failed"), superseded: $t("components.project-repo.superseded")
          }[job.status]}
          {job.reason && job.status !== "ignored" && <pre className="whitespace-pre-wrap break-all">{refusalDetails(job.reason).text}</pre>}
          {canEdit && job.status !== "ignored" && <Button variant="secondary" disabled={!!busy} onClick={() => void retry(job)}>{$t("components.project-repo.deployCommit")}</Button>}
        </li>)}</ul>}
        {link === null && conns.length === 0 && (
          <p className="text-sm text-fg-tertiary">
            {$t("components.project-repo.noConnection")}{" "}
            <Link href={gitHref} className="text-link underline underline-offset-2">
              {$t("components.project-repo.teamGit")}
            </Link>
          </p>
        )}
        {link === null && conns.length > 0 && !canEdit && <p className="text-sm text-fg-tertiary">{$t("components.project-repo.notLinked")}</p>}
        {link === null && conns.length > 0 && canEdit && (
          <div className="space-y-3">
            <Field label={$t("components.project-repo.connection")}>
              <Select value={conn} onValueChange={(v) => { setConn(v); setRepos(null); setRepo(null); }} className="w-full" aria-label={$t("components.project-repo.connection")}>
                {conns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {`${NAME[c.provider]} · ${c.account ?? c.id}`}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex gap-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={$t("components.project-repo.searchPlaceholder")} aria-label={$t("components.project-repo.searchPlaceholder")} maxLength={100} />
              <Button variant="secondary" disabled={busy !== "" || !conn} onClick={() => void search()}>
                {busy === "search" ? $t("components.project-repo.searching") : $t("components.project-repo.search")}
              </Button>
            </div>
            {repos && repos.length === 0 && <p className="text-sm text-fg-tertiary">{$t("components.project-repo.noRepos")}</p>}
            {repos && repos.length > 0 && !repo && (
              <ul className="max-h-64 space-y-1 overflow-y-auto">
                {repos.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 text-sm">
                    <code className="truncate font-mono text-fg">{r.name}</code>
                    <Button size="sm" variant="secondary" onClick={() => { setRepo(r); setBranch(r.defaultBranch ?? ""); }}>
                      {$t("components.project-repo.choose")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {repo && (
              <div className="space-y-3">
                <p className="text-sm">
                  <code className="font-mono text-fg">{repo.name}</code>
                </p>
                <Field label={$t("components.project-repo.folder")}><Input value={folder} onChange={e => setFolder(e.target.value)} /></Field>
                <label><Switch checked={automatic} onCheckedChange={(checked: boolean) => setAutomatic(checked)} aria-label={$t("components.project-repo.deployOnPush")} /> {$t("components.project-repo.deployOnPush")}</label>
                <Field label={$t("components.project-repo.branch")}>
                  <Input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder={repo.defaultBranch ?? undefined} aria-label={$t("components.project-repo.branch")} maxLength={255} />
                </Field>
                <div className="flex gap-2">
                  <Button disabled={busy !== ""} onClick={() => void save()}>
                    {busy === "save" ? $t("components.project-repo.linking") : $t("components.project-repo.link")}
                  </Button>
                  <Button variant="ghost" onClick={() => setRepo(null)}>
                    {$t("components.project-repo.back")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </SettingsCard>
  );
}
