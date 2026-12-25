// A project's webhook and email deliveries (In/Out S1, FOL-786): did the
// request reach us, was it who it said it was, and which flows only start for
// some deliveries, with a box to try one. Moved from Triggers → Deliveries to
// Flow endpoints → Deliveries; the words are the ones it had there.

import { withLearnMore } from "@/components/learn-more";
import { WEBHOOK_OUTCOME_LABEL, labelOf } from "@/components/value-labels";
import { $rich, $t, digits } from "@/i18n";
import { readDeliveries } from "@/lib/webhook";
import type { FlowInfo } from "@/lib/store";
import { LocalTime } from "@/components/local-time";
import { Panel, EmptyState, Chip } from "@foldrun/ui/react/page";
import { Table, THead, TBody, TR, TH, TD } from "@foldrun/ui/react/table";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Webhook } from "lucide-react";
import { FilterTest } from "../triggers/filter-test";

const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

export function DeliveriesSection({ workspace, tenant, flows }: { workspace: string; tenant: string; flows: FlowInfo[] }) {
  const deliveries = readDeliveries(tenant, workspace, 50);
  // A webhook.before hook that answered the sender itself (a URL check) refused nothing.
  const refused = deliveries.filter((d) => d.outcome !== "accepted" && d.outcome !== "dropped" && d.outcome !== "answered");
  // Flows that say which deliveries are theirs (`filter:`), for the Test box.
  const filtered = flows.filter((f) => f.filter != null).map((f) => ({ name: f.name, trigger: f.trigger, filter: f.filter }));
  return (
    <div className="space-y-8">
      <p className="text-sm text-fg-muted">{$t("workspace.endpoints-page.deliveriesLine")}</p>
          {/* Before any flow rule gets a say: did the request reach us, and
              was it who it claimed to be. A bad token or a failed signature
              never becomes a trigger event, so this is the only place it
              shows. */}
          <Panel
            title={$t("workspace.triggers-page.atTheHookAndInboxUrls")}
            description={refused.length ? $t("workspace.triggers-page.refusedBeforeAnyFlowRuleApplied", { length: refused.length }) : $t("workspace.triggers-page.eachRequestToAFlowS")}
            flush
          >
            {deliveries.length === 0 ? (
              <EmptyState bare compact icon={<Webhook />} title={$t("workspace.triggers-page.noDeliveriesYet")} description={$t("workspace.triggers-page.aWebhookOrEmailFlowRecords")} />
            ) : (
              <Table className="min-w-[640px]">
                <THead>
                  <tr>
                    <TH>{$t("workspace.triggers-page.when")}</TH>
                    <TH>{$t("workspace.triggers-page.flow")}</TH>
                    <TH>{$t("workspace.triggers-page.outcome")}</TH>
                    <TH>{$t("workspace.triggers-page.detail")}</TH>
                  </tr>
                </THead>
                <TBody>
                  {deliveries.map((d, i) => (
                    <TR key={`${d.t}-${i}`}>
                      <TD className="whitespace-nowrap tabular-nums text-fg-muted">
                        <LocalTime iso={d.t} options={WHEN} />
                      </TD>
                      <TD className="font-medium text-fg">{d.flow}</TD>
                      <TD className="whitespace-nowrap">
                        <Chip tone={d.outcome === "accepted" || d.outcome === "answered" ? "good" : d.outcome === "dropped" ? "default" : "bad"}>{labelOf(WEBHOOK_OUTCOME_LABEL, d.outcome)}</Chip>
                        {d.count && d.count > 1 ? (
                          <Tooltip label={d.first ? $t("workspace.endpoints-page.firstAt", { at: d.first }) : undefined}>
                            <span className="ms-1.5 text-fg-muted">
                              ×{digits(d.count)}
                            </span>
                          </Tooltip>
                        ) : null}
                      </TD>
                      <TD className="text-fg-muted">{d.detail || "—"}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Panel>

          {/* The flows that only start for some deliveries, and a box to try
              one. A filtered delivery is "did not match the filter". */}
          <Panel
            id="filters"
            title={$t("workspace.triggers-page.filters")}
            description={
              <>
                {withLearnMore($rich("workspace.triggers-page.aFlowWithFilterStartsOnly", { code: (chunks) => <code className="font-mono text-[13px]">{chunks}</code> }), "flows")}
              </>
            }
            flush
          >
            {filtered.length === 0 ? (
              <EmptyState bare compact title={$t("workspace.triggers-page.noFlowHereHasAFilter")} description={$t("workspace.triggers-page.everyDeliveryToAFlowWithout")} />
            ) : (
              <div className="divide-y divide-line">
                {filtered.map((f) => (
                  <FilterTest key={f.name} workspace={workspace} tenant={tenant} flow={f.name} trigger={f.trigger} filter={f.filter} />
                ))}
              </div>
            )}
          </Panel>
        </div>
  );
}
