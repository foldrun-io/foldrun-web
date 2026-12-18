"use client";

// The In and Out doors' create buttons (owner, 5 Dec 2026: every kind has one).
// A trigger and an A2A publication belong to a flow, so "New trigger" and
// "Publish a flow" ask which flow first, then open the same editor the flow's
// own page has: the trigger picker, the A2A form. Nothing here writes on its own.

import { $t } from "@/i18n";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@foldrun/ui/react/dialog";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Select } from "@foldrun/ui/react/select";
import { labelClass } from "@foldrun/ui/react/input";
import { Globe, Webhook, Zap } from "lucide-react";
import Link from "@foldrun/ui/react/link";
import { useCan } from "@/components/role";
import { TriggerEditor } from "../flows/trigger-editor";
import { A2aPublish, type A2aPublished } from "@/components/a2a-publish";

/** The kinds the trigger editor can set; the rest are written in the flow. */
const EDITABLE = new Set(["manual", "schedule", "webhook"]);

export interface FlowChoice {
  name: string;
  trigger: string;
  schedule: string | null;
  timezone: string | null;
  a2a: A2aPublished | null;
}

export function NewForFlow({ what, workspace, tenant, flows }: { what: "trigger" | "a2a"; workspace: string; tenant: string; flows: FlowChoice[] }) {
  // A trigger is an editor's to change; publishing to outside agents an admin's (as on the flow page).
  const may = useCan(what === "a2a" ? "project:manage" : "project:write");
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState("");
  if (!may) return null;
  const picked = flows.find((f) => f.name === flow) ?? null;
  const close = () => {
    setOpen(false);
    setFlow("");
  };
  const Icon = what === "a2a" ? Globe : Zap;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={buttonVariants({ variant: "primary", size: "md" })}>
        <Icon aria-hidden />
        {what === "a2a" ? $t("workspace.triggers-new-for-flow.publishAFlow") : $t("workspace.triggers-new-for-flow.newTrigger")}
      </button>
      <Dialog open={open} onOpenChange={(o) => !o && close()}>
        <DialogContent aria-describedby={undefined} className="top-[10vh] max-h-[85dvh] translate-y-0 rounded-xl" size="lg">
          <div className="max-h-[85dvh] space-y-4 overflow-y-auto p-5">
            <header>
              <DialogTitle className="text-base font-semibold text-fg">
                {what === "a2a" ? $t("workspace.triggers-new-for-flow.publishAFlow") : $t("workspace.triggers-new-for-flow.newTrigger")}
              </DialogTitle>
              <p className="mt-0.5 text-xs text-fg-muted">
                {what === "a2a" ? $t("workspace.triggers-new-for-flow.a2aHint") : $t("workspace.triggers-new-for-flow.triggerHint")}
              </p>
            </header>
            {flows.length === 0 ? (
              <p className="text-sm text-fg-muted">{$t("workspace.triggers-new-for-flow.noFlowYet")}</p>
            ) : (
              <label className="block">
                <span className={`${labelClass} pb-1`}>{$t("workspace.triggers-new-for-flow.flow")}</span>
                <Select searchable value={flow} onChange={(e) => setFlow(e.target.value)} disabled={!!picked} className="w-full">
                  <option value="">{$t("workspace.triggers-new-for-flow.pickAFlow")}</option>
                  {flows.map((f) => (
                    <option key={f.name} value={f.name}>{f.name}</option>
                  ))}
                </Select>
              </label>
            )}
            {picked && what === "trigger" && !EDITABLE.has(picked.trigger) && (
              // email, storage, watch, chained…: their settings live in the flow's file.
              <p className="text-sm text-fg-muted">
                {$t("workspace.triggers-new-for-flow.otherKind", { kind: picked.trigger })}{" "}
                <Link href={`/dashboard/${workspace}/flows?flow=${encodeURIComponent(picked.name)}${tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : ""}`} className="text-link underline underline-offset-2">
                  {$t("workspace.triggers-new-for-flow.openFlow")}
                </Link>
              </p>
            )}
            {picked && what === "trigger" && EDITABLE.has(picked.trigger) && (
              <TriggerEditor key={picked.name} workspace={workspace} tenant={tenant} flow={picked.name} trigger={picked.trigger} schedule={picked.schedule} timezone={picked.timezone} startOpen onClose={close} />
            )}
            {picked && what === "a2a" && (
              <A2aPublish key={picked.name} workspace={workspace} tenant={tenant} flow={picked.name} initial={picked.a2a} startOpen />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The outbound door's create action: a project's webhook is one setting, on
 *  the settings page. Saving it needs project:manage, so only a manager sees it. */
export function NewWebhookLink({ href }: { href: string }) {
  const may = useCan("project:manage");
  if (!may) return null;
  return (
    <Link href={href} className={buttonVariants({ variant: "primary" })}>
      <Webhook aria-hidden />
      {$t("workspace.triggers-new-for-flow.newWebhook")}
    </Link>
  );
}
