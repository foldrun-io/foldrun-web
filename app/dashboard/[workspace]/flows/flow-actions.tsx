"use client";

// The "…" beside a flow's Run button: the smaller things done to a flow —
// its Versions, its .zip, and the way to delete it (which asks on the
// Settings tab, where the danger card says what breaks).

import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { useEffect } from "react";
import { Download, MoreHorizontal, Trash2 } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@foldrun/ui/react/menu";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { VersionsMenuItem, useVersions } from "@/components/versions";
import { useCan } from "@/components/role";

export function FlowMoreMenu({ workspace, tenant, flow, file, deleteHref }: { workspace: string; tenant: string; flow: string; file: string; deleteHref: string }) {
  const versions = useVersions({ tenant, source: { workspace }, path: `flows/${file}` });
  const mayWrite = useCan("workspace:write");
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="secondary" size="icon-sm" aria-label={$t("workspace.flows-flow-actions.moreFor", { flow: String(flow) })}>
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <VersionsMenuItem onOpen={versions.open} />
          <Tooltip label={$t("workspace.flows-flow-actions.downloadThisFlowAndWhatIt")} side="left">
            <MenuItem asChild>
              <a href={`/v1/workspaces/${encodeURIComponent(workspace)}/export?kind=flow&name=${encodeURIComponent(flow)}`} download>
                <Download />
                {$t("workspace.flows-flow-actions.exportZip")}
              </a>
            </MenuItem>
          </Tooltip>
          {mayWrite && (
            <>
              <MenuSeparator />
              <MenuItem tone="danger" asChild>
                <Link href={deleteHref}>
                  <Trash2 />
                  {$t("workspace.flows-flow-actions.deleteFlow")}
                </Link>
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      {versions.sheet}
    </>
  );
}

/** Old links named a flow by its card's anchor (`/flows#flow-digest`); the
 *  list has no cards now, so such a link opens that flow's own page. */
export function FlowHashRedirect({ flows, query }: { flows: { name: string; anchor: string }[]; query: string }) {
  useEffect(() => {
    let hash = window.location.hash.replace(/^#/, "");
    try {
      hash = decodeURIComponent(hash);
    } catch {
      /* a hash that is not encoding stays as written */
    }
    const hit = hash ? flows.find((f) => f.anchor === hash) : undefined;
    if (hit) window.location.replace(`${window.location.pathname}?flow=${encodeURIComponent(hit.name)}${query}`);
  }, [flows, query]);
  return null;
}
