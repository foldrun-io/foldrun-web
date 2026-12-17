// The flow a hook URL belongs to: one that exists and starts by webhook or
// by email. Shared by GET …/hooks/<flow> (read the URL) and POST …/rotate
// (change it), so the two refuse the same things the same way (30 Oct 2026).
// Rotate used to answer 200 with a URL for a flow that did not exist, or that
// no delivery could ever start.
//
// An email flow's inbox is guarded by the same derived token as a webhook
// (at its inbound email address), so it is read and rotated through the same routes, answered
// with its inbox path (In/Out S1, FOL-786): before, nothing could rotate an
// email flow's token at all.

import { ApiError } from "./api.ts";
import { listFlows } from "@/lib/store";

export type HookDoor = "webhook" | "email";

export function requireWebhookFlow(tenant: string, workspace: string, flow: string): HookDoor {
  const found = listFlows(tenant, workspace).find((f) => f.name === flow);
  if (!found) throw new ApiError(`no flow "${flow}" in ${workspace}`, 404);
  if (found.trigger !== "webhook" && found.trigger !== "email") {
    throw new ApiError(`flow "${flow}" is trigger: ${found.trigger || "manual"}, not webhook or email — it has no hook URL`, 409);
  }
  return found.trigger;
}
