"use client";

import { useEffect, useState } from "react";
import Link from "@foldrun/ui/react/link";
import { Panel, Chip } from "@foldrun/ui/react/page";
import { $t } from "@/i18n";
import type { SourceLinks as Graph } from "@/lib/source-links";

type Props = { workspace?: string; tenant: string; path: string; initial?: Graph };

function fileHref(file: string, tenant: string, workspace?: string) {
  if (!workspace && file.startsWith("projects/")) {
    const [, project, ...parts] = file.split("/");
    return fileHref(parts.join("/"), tenant, project);
  }
  const query = new URLSearchParams();
  if (tenant !== "default") query.set("tenant", tenant);
  if (workspace && !file.startsWith("library/")) {
    query.set("path", file);
    return `/dashboard/${encodeURIComponent(workspace)}/edit?${query}`;
  }
  const [kind, ...parts] = file.replace(/^library\//, "").split("/");
  query.set("kind", kind);
  query.set("path", parts.join("/"));
  return `/dashboard/library/edit?${query}`;
}

export function SourceLinksView({ graph, tenant, workspace }: Omit<Props, "path"> & { graph: Graph }) {
  return <div className="space-y-3">{(["links", "backlinks"] as const).map(section =>
    <Panel key={section} title={section === "links" ? $t("components.source-links.links") : $t("components.source-links.backlinks")}>
      {graph[section].length ? <ul className="space-y-1 text-sm">{graph[section].map((edge, index) =>
        <li key={index}>
          {edge.path ? <Link className="text-link underline" href={fileHref(edge.path, tenant, workspace)}>{edge.path}</Link>
            : <>{edge.name} <Chip tone="bad">{$t("components.source-links.broken")}</Chip></>}
          <span className="ms-2 text-fg-muted">{edge.field} · {edge.line}</span>
        </li>)}</ul> : <p className="text-sm text-fg-muted">{section === "links" ? $t("components.source-links.emptyLinks") : $t("components.source-links.emptyBacklinks")}</p>}
    </Panel>)}</div>;
}

function LoadLinks({ workspace, tenant, path }: Props) {
  const [graph, setGraph] = useState<Graph>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ path });
    const options = { signal: controller.signal, headers: { "x-foldrun-organization": tenant } };
    const request = workspace
      ? fetch(`/v1/projects/${encodeURIComponent(workspace)}/links?${query}`, options)
      : fetch(`/v1/organization/library/links?${query}`, options);
    request
      .then(async response => {
        if (!response.ok) throw new Error(String(response.status));
        const result = await response.json();
        if (!controller.signal.aborted) setGraph(result);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [workspace, tenant, path]);
  if (failed) return <p className="text-sm text-fg-muted">{$t("components.source-links.failed")}</p>;
  return graph ? <SourceLinksView graph={graph} workspace={workspace} tenant={tenant} /> : null;
}

export function SourceLinks(props: Props) {
  if (!props.path.endsWith(".md") || props.path.split("/").includes("state")) return null;
  if (props.initial) return <SourceLinksView {...props} graph={props.initial} />;
  return <LoadLinks key={JSON.stringify([props.workspace, props.tenant, props.path])} {...props} />;
}
