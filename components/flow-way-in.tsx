// A webhook or email flow's own address, on the flow's Trigger card (owner,
// 12 Dec 2026: a flow that starts on an event shows where to send it, there,
// as every workflow tool does). The same answer as Flow endpoints: the URL
// (with its token for someone who manages the project and has a confirmed
// login), what the door checks, and a request to try it with.

import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { headers } from "next/headers";
import { Chip } from "@foldrun/ui/react/page";
import { webhookPath } from "@/lib/webhook";
import { CopyField } from "@/components/copy-field";
import { installOrigin } from "@/server/auth-flows";
import { flowWayIn } from "@/server/connections";
import type { FlowInfo } from "@/lib/store";
import { requestBrand } from "@/server/locale";
import { viewerShareReader } from "@/server/users";
import { RotateHookButton } from "@/app/dashboard/settings/rotate-hook";

/** What a sender puts in its request, by `signature:` scheme: every header
 *  the door checks (Codex: a timestamp or delivery id is needed too). */
/** One argument for a POSIX shell: single-quoted, a quote inside closed and reopened. */
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const SIGNED_HEADERS: Record<string, string[]> = {
  standard: ["webhook-id: <message id>", "webhook-timestamp: <unix seconds>", "webhook-signature: v1,<base64 signature>"],
  github: ["X-Hub-Signature-256: sha256=<hex signature>"],
  stripe: ["Stripe-Signature: t=<unix seconds>,v1=<hex signature>"],
  slack: ["X-Slack-Request-Timestamp: <unix seconds>", "X-Slack-Signature: v0=<hex signature>"],
  hmac: ["X-Signature: <hex signature>"],
};

export async function FlowWayIn({ tenant, workspace, flow: f }: { tenant: string; workspace: string; flow: FlowInfo }) {
  const flow = f.name;
  const reqHeaders = await headers();
  const host = reqHeaders.get("host");
  const hostOrigin = `${host && /^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https"}://${host ?? "localhost"}`;
  const origin = installOrigin() ?? hostOrigin;
  const e = flowWayIn(origin, tenant, workspace, f, await requestBrand()).find((x) => x.door === "webhook" || x.door === "email");
  if (!e) return null;
  // One verified session decides: a manager with a confirmed login (or the
  // explicit no-auth dev mode), never a missing role read as a manager (Codex).
  const seesToken = (await viewerShareReader()).admin;
  const url = seesToken ? new URL(webhookPath(tenant, workspace, flow, e.door === "email" ? "email" : "webhook"), e.url).href : e.url;
  const signed = e.signature ? (SIGNED_HEADERS[e.signature] ?? []) : [];
  const header = signed.map((h) => h.split(":")[0]).join(", ");
  const amp = tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : "";
  return (
    <div className="mb-4 space-y-2">
      <p className="text-sm font-medium text-fg">{e.door === "email" ? $t("components.flow-way-in.inboxUrl") : $t("components.flow-way-in.webhookUrl")}</p>
      <div className="flex min-w-0 items-center gap-2">
        <CopyField label={e.door === "email" ? $t("components.flow-way-in.inboxUrl") : $t("components.flow-way-in.webhookUrl")} value={url} className="w-full min-w-0" />
        {seesToken ? <RotateHookButton workspace={workspace} flow={flow} tenant={tenant} /> : null}
      </div>
      {!seesToken ? <p className="text-xs text-fg-muted">{$t("workspace.endpoints-page.tokenForManagers")}</p> : null}
      <div className="flex flex-wrap gap-1">
        {e.signature ? <Chip tone="good">{$t("workspace.endpoints-page.signature", { scheme: e.signature })}</Chip> : null}
        {e.filter ? <Chip>{$t("workspace.endpoints-page.filter")}</Chip> : null}
        {e.hooks.map((h) => <Chip key={h}>{$t("workspace.endpoints-page.hook", { name: h })}</Chip>)}
        {e.startHooks.map((h) => <Chip key={`start:${h}`}>{$t("workspace.endpoints-page.startHook", { name: h })}</Chip>)}
        {e.startHooksProblem ? <Chip tone="bad">{$t("workspace.endpoints-page.startHooksBroken")}</Chip> : null}
      </div>
      {e.door === "webhook" ? (
        <>
          <p className="text-xs text-fg-muted">
            {header ? $t("components.flow-way-in.howSigned", { scheme: e.signature ?? "", header }) : $t("components.flow-way-in.howPosted")}
          </p>
          {seesToken ? (
            <pre className="overflow-x-auto rounded-md border border-line bg-sunken p-3 font-mono text-xs text-fg-secondary">
              {`curl -X POST ${shellQuote(url)} \\\n  -H 'content-type: application/json'${signed.map((h) => ` \\\n  -H '${h}'`).join("")} \\\n  -d '{"hello":"world"}'`}
            </pre>
          ) : null}
        </>
      ) : null}
      <p className="text-xs">
        <Link href={`/dashboard/${workspace}/endpoints?tab=deliveries${amp}`} className="text-link underline underline-offset-2">{$t("components.flow-way-in.recentDeliveries")}</Link>
      </p>
    </div>
  );
}
