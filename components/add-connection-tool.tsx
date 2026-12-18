"use client";

import { dashboardJson } from "@/components/dashboard-response";
import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Checkbox } from "@foldrun/ui/react/choice";
import { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from "@foldrun/ui/react/dialog";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { Field } from "@foldrun/ui/react/page";
import { Select } from "@foldrun/ui/react/select";
import { useBrowserValue } from "@/components/browser-value";
import { oauthConnectionsHref } from "@/shared/oauth-connection-location";
import { clearConnectionToolDraft, parseConnectionToolDraft, readConnectionToolDraft, writeConnectionToolDraft, type ConnectionToolDraft } from "./connection-tool-draft";
import { $t } from "@/i18n";
import { isNewToolName } from "@/lib/tool-names";
import {
  connectionToolFiles, headerNameValid, HTTP_METHODS, toolAddressValid, toolSignInChoices, unpinnedConnectionProgram, type ToolKind,
} from "./connection-tool-model";

type Props = {
  mcp: boolean;
  tenant: string;
  project: string | null;
  projects: string[];
  organization: boolean;
  canConnectOAuth: boolean;
};

type Secret = Parameters<typeof toolSignInChoices>[0][number];
type Grant = Parameters<typeof toolSignInChoices>[1][number];

export function AddConnectionTool(props: Props) {
  const rawDraft = useBrowserValue(() => {
    const id = new URLSearchParams(window.location.search).get("resume_tool");
    if (!id) return "";
    const raw = readConnectionToolDraft();
    return parseConnectionToolDraft(raw)?.id === id ? raw : "";
  }, "");
  const candidate = parseConnectionToolDraft(rawDraft);
  const draft = candidate && candidate.mcp === props.mcp && candidate.tenant === props.tenant &&
    (candidate.project ? props.projects.includes(candidate.project) : props.organization) ? candidate : undefined;
  return <AddToolDialog key={draft?.id ?? "new"} {...props} draft={draft} />;
}

function AddToolDialog({ draft, ...props }: Props & { draft?: ConnectionToolDraft }) {
  const [open, setOpen] = useState(!!draft);
  const [busy, setBusy] = useState(false);
  const label = props.mcp ? $t("components.connections-view.addMcp") : $t("components.connections-view.addApi");
  function close() {
    if (draft) {
      clearConnectionToolDraft();
      const url = new URL(window.location.href);
      url.searchParams.delete("resume_tool");
      window.history.replaceState(null, "", url);
    }
    setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { if (next) setOpen(true); else close(); } }}>
      <DialogTrigger asChild><Button variant="primary"><Plus aria-hidden />{label}</Button></DialogTrigger>
      <DialogContent hideClose={busy}>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{$t("components.add-connection-tool.description")}</DialogDescription>
        </DialogHeader>
        {open && <ConnectionToolForm {...props} label={label} busy={busy} setBusy={setBusy} draft={draft} close={close} />}
      </DialogContent>
    </Dialog>
  );
}

function ConnectionToolForm({ mcp, tenant, project, projects, organization, canConnectOAuth, label, busy, setBusy, close, draft }: Props & {
  draft?: ConnectionToolDraft;
  label: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  close: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const [scope, setScope] = useState(draft ? (draft.project ? "project" : "organization") : organization && project === null ? "organization" : "project");
  const [workspace, setWorkspace] = useState(draft?.project ?? project ?? (projects.length === 1 ? projects[0] : ""));
  const [name, setName] = useState(draft?.name ?? "");
  const [kind, setKind] = useState<ToolKind>(draft?.kind ?? (mcp ? "http" : "rest"));
  const [address, setAddress] = useState(draft?.address ?? "");
  const [args, setArgs] = useState(draft?.args ?? "");
  const [proto, setProto] = useState(draft?.proto ?? "");
  const [methods, setMethods] = useState<string[]>(draft?.methods ?? ["GET"]);
  const [auth, setAuth] = useState(draft ? "oauth" : "none");
  const [header, setHeader] = useState("Authorization");
  const [secret, setSecret] = useState(draft?.selected ?? "");
  const [vault, setVault] = useState<{ key: string; entries: Secret[]; grants: Grant[]; failed?: boolean }>();
  const [error, setError] = useState("");
  const selectedProject = scope === "project" ? workspace : "";
  const headers = { "x-foldrun-organization": tenant, "content-type": "application/json" };
  const usesVault = kind !== "stdio" && (auth === "header" || auth === "oauth");
  const vaultKey = JSON.stringify([tenant, selectedProject, auth]);

  useEffect(() => {
    if (!usesVault || (scope === "project" && !selectedProject)) return;
    const controller = new AbortController();
    const query = selectedProject ? `?project=${encodeURIComponent(selectedProject)}` : "";
    void (async () => {
      try {
        const options = { headers: { "x-foldrun-organization": tenant }, signal: controller.signal };
        const [res, oauthRes] = await Promise.all([
          fetch(`/v1/secrets${query}`, options),
          auth === "oauth" ? fetch("/v1/oauth/connections", options) : undefined,
        ]);
        if (!res.ok || (oauthRes && !oauthRes.ok)) throw new Error();
        const data = await dashboardJson(res) as { secrets: Secret[] };
        const grants = oauthRes ? (await dashboardJson(oauthRes) as { connections: Grant[] }).connections : [];
        if (!controller.signal.aborted) setVault({ key: vaultKey, entries: data.secrets, grants });
      } catch {
        if (!controller.signal.aborted) setVault({ key: vaultKey, entries: [], grants: [], failed: true });
      }
    })();
    return () => controller.abort();
  }, [tenant, selectedProject, scope, usesVault, vaultKey, auth]);

  const currentVault = vault?.key === vaultKey ? vault : undefined;
  const choices = toolSignInChoices(currentVault?.entries ?? [], currentVault?.grants ?? [], selectedProject, auth === "oauth");
  const authValid = !usesVault || (
    (auth !== "header" || headerNameValid(header)) && choices.some((entry) => entry.name === secret)
  );

  function selectSecret(value: string) {
    if (value !== "new") { setSecret(value); return; }
    const id = crypto.randomUUID();
    const source = new URL(window.location.href);
    source.searchParams.set("resume_tool", id);
    try {
      writeConnectionToolDraft({ id, tenant, project: selectedProject || undefined, source: source.pathname + source.search,
        mcp, name, kind, address, args, proto, methods });
      router.push(oauthConnectionsHref(tenant, selectedProject || undefined, id));
    } catch {
      setError($t("components.add-connection-tool.draftFailed"));
    }
  }

  const nameOk = isNewToolName(name);
  const addressOk = toolAddressValid(kind, address, usesVault);
  const unpinned = kind === "stdio" ? unpinnedConnectionProgram(address, args) : null;
  const valid = nameOk && addressOk && !unpinned && authValid &&
    (scope === "organization" || !!workspace) &&
    (kind !== "rest" || methods.length > 0) && (kind !== "grpc" || !!proto.trim());

  const changeKind = (value: string) => {
    setKind(value as ToolKind);
    setAddress("");
    setAuth("none");
    setSecret("");
  };
  const request = async (url: string, method: string, body: unknown) => {
    const res = await fetch(url, { method, headers, body: JSON.stringify(body) });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error || $t("components.add-connection-tool.saveFailed"));
    return result;
  };

  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      const files = connectionToolFiles({ kind, name, address, args, methods, proto, secret: usesVault ? secret : "",
        header: auth === "oauth" ? "Authorization" : header,
        bearer: auth === "oauth" || header.toLowerCase() === "authorization",
      });
      const library = scope === "organization";
      const endpoint = library ? "/v1/organization/tools" : `/v1/projects/${encodeURIComponent(workspace)}/source`;
      const pathOf = (path: string) => library ? path : `tools/${path}`;
      if (kind === "grpc") {
        const manifestPath = pathOf(`${name}/tool.md`);
        const manifest = await fetch(`${endpoint}?path=${encodeURIComponent(manifestPath)}`, { headers });
        if (manifest.ok) throw new Error($t("components.add-connection-tool.toolExists"));
        if (manifest.status !== 404) throw new Error($t("components.add-connection-tool.saveFailed"));
      }
      for (const file of files) {
        const path = pathOf(file.path);
        try {
          await request(endpoint, "PUT", { path, content: file.content, ifMatch: null });
        } catch (err) {
          // Reuse an identical proto when retrying a partial gRPC write.
          if (!(kind === "grpc" && file.path.endsWith(".proto"))) throw err;
          const existing = await fetch(`${endpoint}?path=${encodeURIComponent(path)}`, { headers });
          if (!existing.ok || (await existing.json()).content !== file.content) throw err;
        }
      }
      close();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : $t("components.add-connection-tool.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const addressLabel = kind === "stdio" ? $t("components.add-connection-tool.command")
    : kind === "grpc" ? $t("components.add-connection-tool.target")
    : kind === "rest" ? $t("components.add-connection-tool.baseUrl")
    : $t("components.add-connection-tool.url");

  return (
    <form className="flex min-h-0 flex-col" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <DialogBody className="grid gap-3">
        <Field label={$t("components.connections-view.name")} hint={$t("components.add-connection-tool.nameHint")} error={name && !nameOk ? $t("components.add-connection-tool.nameHint") : undefined}>
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!name && !nameOk} disabled={busy} autoFocus />
        </Field>
        <Field label={$t("components.add-connection-tool.scope")} htmlFor={`${id}-scope`}>
          <Select className="w-full" id={`${id}-scope`} value={scope} disabled={busy} onValueChange={(value) => { setScope(value); setSecret(""); }}>
            {organization && <option value="organization">{$t("components.connections-view.organizationScope")}</option>}
            {projects.length > 0 && <option value="project">{$t("components.connections-view.project")}</option>}
          </Select>
        </Field>
        {scope === "project" && (
          <Field label={$t("components.connections-view.project")} htmlFor={`${id}-project`}>
            <Select className="w-full" id={`${id}-project`} value={workspace} disabled={busy} onValueChange={(value) => { setWorkspace(value); setSecret(""); }}>
              <option value="">{$t("components.add-connection-tool.chooseProject")}</option>
              {projects.map((value) => <option key={value} value={value}>{value}</option>)}
            </Select>
          </Field>
        )}
        <Field label={mcp ? $t("components.connections-view.transport") : $t("components.connections-view.kind")} htmlFor={`${id}-kind`}>
          <Select className="w-full" id={`${id}-kind`} value={kind} disabled={busy} onValueChange={changeKind}>
            {mcp ? <>
              <option value="http">{$t("components.add-connection-tool.streamable")}</option>
              <option value="sse">{$t("values.mcpTransport.sse")}</option>
              <option value="stdio">{$t("components.add-connection-tool.sandboxProgram")}</option>
            </> : <>
              <option value="rest">{$t("components.add-connection-tool.rest")}</option>
              <option value="graphql">{$t("values.apiKind.graphql")}</option>
              <option value="websocket">{$t("values.apiKind.websocket")}</option>
              <option value="grpc">{$t("values.apiKind.grpc")}</option>
            </>}
          </Select>
        </Field>
        <Field label={addressLabel} error={address && !addressOk ? $t("components.add-connection-tool.addressInvalid") : undefined}>
          <Input value={address} onChange={(e) => setAddress(e.target.value)} aria-invalid={!!address && !addressOk} disabled={busy} />
        </Field>
        {kind === "stdio" && (
          <Field label={$t("components.add-connection-tool.arguments")} hint={$t("components.add-connection-tool.argumentsHint")}
            error={unpinned ? $t("components.add-connection-tool.pinRequired", { pkg: unpinned }) : undefined}>
            <Textarea value={args} onChange={(e) => setArgs(e.target.value)} disabled={busy} rows={3} placeholder={"-y\n@example/server@1.2.3"} />
          </Field>
        )}
        {kind === "rest" && (
          <fieldset>
            <legend className="text-sm font-medium">{$t("components.connections-view.methods")}</legend>
            <div className="mt-2 flex flex-wrap gap-3">
              {HTTP_METHODS.map((method) => (
                <label key={method} className="inline-flex items-center gap-1.5 text-sm">
                  <Checkbox checked={methods.includes(method)} disabled={busy} onCheckedChange={(on) => setMethods((current) => on ? [...current, method] : current.filter((value) => value !== method))} />
                  {method}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {kind === "grpc" && (
          <Field label={$t("components.add-connection-tool.proto")} hint={$t("components.add-connection-tool.protoHint")}>
            <Textarea value={proto} onChange={(e) => setProto(e.target.value)} disabled={busy} rows={5} className="font-mono" />
          </Field>
        )}
        {kind !== "stdio" && (
          <Field label={$t("components.add-connection-tool.signIn")} htmlFor={`${id}-auth`}>
            <Select className="w-full" id={`${id}-auth`} value={auth} disabled={busy} onValueChange={(value) => { setAuth(value); setSecret(""); }}>
              <option value="none">{$t("components.add-connection-tool.noAuth")}</option>
              <option value="header">{$t("components.add-connection-tool.headerSecret")}</option>
              <option value="oauth">{$t("components.add-connection-tool.oauth")}</option>
            </Select>
          </Field>
        )}
        {auth === "header" && (
          <Field label={$t("components.add-connection-tool.headerName")} hint={$t("components.add-connection-tool.headerHint")}>
            <Input value={header} onChange={(e) => setHeader(e.target.value)} aria-invalid={!headerNameValid(header)} disabled={busy} />
          </Field>
        )}
        {usesVault && (
          <Field label={auth === "oauth" ? $t("components.add-connection-tool.oauth") : $t("components.connections-view.secret")} htmlFor={`${id}-secret`}
            error={currentVault?.failed ? $t("components.add-connection-tool.vaultFailed") : undefined}>
            <Select className="w-full" id={`${id}-secret`} value={secret} disabled={busy || (scope === "project" && !selectedProject)} onValueChange={selectSecret}>
              <option value="">{auth === "oauth" ? $t("components.add-connection-tool.chooseConnection") : $t("components.add-connection-tool.chooseSecret")}</option>
              {auth === "oauth" && canConnectOAuth && <option value="new">{$t("components.add-connection-tool.connectOAuth")}</option>}
              {choices.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
            </Select>
          </Field>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>{$t("components.add-connection-tool.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={busy || !valid}>{label}</Button>
      </DialogFooter>
    </form>
  );
}
