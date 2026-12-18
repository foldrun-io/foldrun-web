"use client";

import { useEffect } from "react";
import Link from "@foldrun/ui/react/link";
import { $t } from "@/i18n";
import { useBrowserValue } from "./browser-value";
import { connectionToolSource, draftForConnection, returnToConnectionTool } from "./connection-tool-draft";

export function OAuthToolReturn({ tenant, workspace, flow, connected }: {
  tenant: string;
  workspace?: string;
  flow: string;
  connected?: string;
}) {
  const back = useBrowserValue(() => {
    const draft = draftForConnection(tenant, workspace, flow);
    return draft ? connectionToolSource(draft) : null;
  }, null);

  useEffect(() => {
    if (connected && draftForConnection(tenant, workspace, flow)?.pending === connected) {
      returnToConnectionTool(tenant, workspace, flow, connected);
    }
  }, [connected, tenant, workspace, flow]);

  return back ? <Link href={back} className="text-sm">{$t("components.add-connection-tool.backToTool")}</Link> : null;
}
