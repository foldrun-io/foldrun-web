import path from "node:path";
import { dataRoot } from "@/lib/paths";
import { withFileLock } from "@/lib/storage";
import { records } from "@/lib/records";
import { deployEvents, saveDeployEvent } from "@/lib/deploy-events";
import { deployHookLine } from "@/lib/deploy-project";
import { runPlatformHooks } from "@/lib/platform-hooks";
import { recoverSourceIfNeeded, withSourceLock } from "@/lib/source-lock";
import { flushRevisions, sourceOperationCommitted } from "@/lib/workspace-revisions";
import { opsError } from "@/lib/ops-log";
import { audit } from "./audit";

export async function deliverDeployEvents(tenant: string, workspace: string, only?: string) {
  await recoverSourceIfNeeded(tenant, workspace);
  const lines: string[] = [];
  for (const pending of deployEvents(tenant, workspace)) {
    if (only ? only !== pending.id : Date.now() - (pending.createdAt ?? 0) < 120_000) continue;
    const deliverClaimed = async () => {
      const event = await withSourceLock(tenant, workspace, async () => {
        const current = deployEvents(tenant, workspace).find(e => e.id === pending.id);
        if (!current || current.unchanged) return current;
        await flushRevisions({ tenant, workspace });
        if (await sourceOperationCommitted(tenant, workspace, current.id)) return current;
      });
      if (!event) return;
      const save = (done = false) => withSourceLock(tenant, workspace, async () => {
        if (deployEvents(tenant, workspace).some(e => e.id === event.id)) saveDeployEvent(tenant, workspace, event, done);
      });
      const errors: unknown[] = [];
      const deliver = async (consumer: string, send: (key: string) => Promise<void>) => {
        if (event.completed.includes(consumer)) return;
        try {
          await send(event.id + "/" + consumer);
          event.completed.push(consumer);
          await save();
        } catch (err) {
          errors.push(err);
          opsError("deploy.delivery_failed", err, { tenant, workspace, consumer });
        }
      };
      await deliver("audit", key => audit("project.deployed", { actor: event.actor, tenant, subject: workspace, detail: event.detail, deliveryId: key }));
      for (const [i, policy] of event.policy.entries()) {
        await deliver("policy-" + i, key => audit(policy.action, { ...policy, tenant, actor: event.actor, deliveryId: key }));
      }
      for (const [i, hook] of event.hooks.entries()) {
        await deliver("hook-" + i, async key => {
          const verdict = await runPlatformHooks([hook], "deploy.after", { ...event.input, deliveryId: key }, { key: tenant, failClosed: false });
          const result = verdict.results[0];
          const line = result && deployHookLine(result, "deploy.after");
          if (result?.did === "error") throw new Error(line ?? "Deploy hook failed");
          if (line) event.lines.push(line);
        });
      }
      if (event.lines.length && !errors.length) await deliver("hook-audit", key => audit("project.deploy_hooks", {
        actor: event.actor, tenant, subject: workspace, deliveryId: key, detail: { workspace, door: event.input.door, lines: event.lines.slice(0, 20) },
      }));
      lines.push(...event.lines);
      if (!errors.length) await save(true);
    };
    const port = records(tenant, workspace);
    if (port) await port.lock("deploy-delivery:" + pending.id, deliverClaimed);
    else await withFileLock(path.join(dataRoot(), tenant, ".locks", "deploy-delivery-" + pending.id), deliverClaimed);
  }
  return lines;
}
