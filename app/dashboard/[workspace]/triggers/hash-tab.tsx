"use client";

// Links written before the page had tabs name a section by its anchor: the
// notify: failure email sent before In/Out S1 says `/triggers#deliveries`.
// Those sections moved off this page (FOL-786): #deliveries to Flow
// notifications, #filters and #a2a to Flow endpoints. An anchor fragment
// never reaches the server, so the move is made here.

import { useEffect } from "react";
import { movedTriggersAnchor } from "@/components/nav-model";

export function HashTab({ workspace, tenant }: { workspace: string; tenant: string }) {
  useEffect(() => {
    const to = movedTriggersAnchor(workspace, window.location.hash.replace(/^#/, ""), tenant);
    if (to) window.location.replace(to);
  }, [workspace, tenant]);
  return null;
}
