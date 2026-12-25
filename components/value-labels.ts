// The words for values the code compares (a run's status, a role, a webhook
// outcome): the code keeps the value, the page shows its label from
// messages/<locale>/values.json. Owner, 17 Nov 2026: no language hard-coded
// in the dashboard. A value in no map is shown as itself (forward-compatible
// with a value the server adds before the dashboard knows it).
//
// File syntax (network: trusted, size: large, transport: mcp, an eval's
// contains:) is not here: the page shows what the person writes in the file.

import platformEnglish from "@/components/platform-english.json" with { type: "json" };
import { $t, localized } from "@/i18n";

/** The label for a value, or the value itself when it has none yet. */
export function labelOf(map: Readonly<Record<string, string>>, value: string): string {
  return map[value] ?? value;
}

export const FLOW_TRIGGER_LABEL = localized(() => ({
  manual: $t("values.flowTrigger.manual"),
  schedule: $t("values.flowTrigger.schedule"),
  webhook: $t("values.flowTrigger.webhook"),
  email: $t("values.flowTrigger.email"),
  storage: $t("values.flowTrigger.storage"),
  watch: $t("values.flowTrigger.watch"),
  flow: $t("values.flowTrigger.flow"),
  once: $t("values.flowTrigger.once"),
  websocket: $t("values.flowTrigger.websocket"),
}));

export const BATCH_STATUS_LABEL = localized(() => ({
  in_progress: $t("values.batchStatus.inProgress"), canceling: $t("values.batchStatus.canceling"), ended: $t("values.batchStatus.ended"),
}));

export const PROJECT_MOVE_STATUS_LABEL = localized(() => ({
  requested: $t("values.projectMoveStatus.requested"),
  awaiting_name_confirmation: $t("values.projectMoveStatus.awaitingName"),
  accepted: $t("values.projectMoveStatus.accepted"),
  moving: $t("values.projectMoveStatus.moving"),
  moved: $t("values.projectMoveStatus.moved"),
  failed: $t("values.projectMoveStatus.failed"),
  declined: $t("values.projectMoveStatus.declined"),
  cancelled: $t("values.projectMoveStatus.cancelled"),
  expired: $t("values.projectMoveStatus.expired"),
}));

export const RUN_STATUS_LABEL: Readonly<Record<string, string>> = localized(() => ({ "queued": $t("values.runStatus.queued"), "running": $t("values.runStatus.running"), "awaiting-approval": $t("values.runStatus.awaitingApproval"), "completed": $t("values.runStatus.completed"), "failed": $t("values.runStatus.failed"), "stopped": $t("values.runStatus.stopped") }));

export const STEP_STATUS_LABEL: Readonly<Record<string, string>> = localized(() => ({ "pending": $t("values.stepStatus.pending"), "awaiting-approval": $t("values.stepStatus.awaitingApproval"), "running": $t("values.stepStatus.running"), "completed": $t("values.stepStatus.completed"), "failed": $t("values.stepStatus.failed"), "skipped": $t("values.stepStatus.skipped") }));

/** What holds a step's sandbox that waits for a machine (StepRecord.placementWait, 9 Dec 2026). */
export const PLACEMENT_WAIT_LABEL: Readonly<Record<string, string>> = localized(() => ({ "placement": $t("values.placementWait.placement"), "machine": $t("values.placementWait.machine"), "capacity": $t("values.placementWait.capacity") }));

export const EVAL_RESULT_LABEL: Readonly<Record<string, string>> = localized(() => ({ "pass": $t("values.evalResult.pass"), "fail": $t("values.evalResult.fail"), "error": $t("values.evalResult.error") }));

export const TARGET_KIND_LABEL: Readonly<Record<string, string>> = localized(() => ({ "agent": $t("values.targetKind.agent"), "flow": $t("values.targetKind.flow"), "eval": $t("values.targetKind.eval") }));

export const FILE_CHANGE_LABEL: Readonly<Record<string, string>> = localized(() => ({ "added": $t("values.fileChange.added"), "updated": $t("values.fileChange.updated"), "removed": $t("values.fileChange.removed"), "created": $t("values.fileChange.created"), "deleted": $t("values.fileChange.deleted"), "edited": $t("values.fileChange.edited"), "new": $t("values.fileChange.new"), "changed": $t("values.fileChange.changed") }));

export const LINK_STATE_LABEL: Readonly<Record<string, string>> = localized(() => ({ "live": $t("values.linkState.live"), "reconnecting": $t("values.linkState.reconnecting"), "connecting": $t("values.linkState.connecting"), "closed": $t("values.linkState.closed"), "last": $t("values.linkState.last") }));

/** A held trigger connection's state (FOL-686), and why one was refused. */
export const SOCKET_STATE_LABEL: Readonly<Record<string, string>> = localized(() => ({ "connecting": $t("values.socketState.connecting"), "connected": $t("values.socketState.connected"), "reconnecting": $t("values.socketState.reconnecting"), "refused": $t("values.socketState.refused"), "closed": $t("values.socketState.closed") }));
export const SOCKET_REASON_LABEL: Readonly<Record<string, string>> = localized(() => ({ "not-priced": $t("values.socketReason.not-priced"), "no-funds": $t("values.socketReason.no-funds"), "config": $t("values.socketReason.config"), "secret": $t("values.socketReason.secret") }));

export const WEBHOOK_OUTCOME_LABEL: Readonly<Record<string, string>> = localized(() => ({ "error": $t("values.webhookOutcome.error"), "accepted": $t("values.webhookOutcome.accepted"), "invalid-token": $t("values.webhookOutcome.invalidToken"), "invalid-signature": $t("values.webhookOutcome.invalidSignature"), "not-webhook": $t("values.webhookOutcome.notWebhook"), "no-flow": $t("values.webhookOutcome.noFlow"), "dropped": $t("values.webhookOutcome.dropped"), "hook-refused": $t("values.webhookOutcome.hookRefused"), "answered": $t("values.webhookOutcome.answered") }));

/** What each webhook event means (FOL-683), core's names in the reader's language. */
const WEBHOOK_EVENT_DESCRIPTION: Readonly<Record<string, string>> = localized(() => ({ "failed": $t("values.webhookEvent.failed"), "completed": $t("values.webhookEvent.completed"), "blocked": $t("values.webhookEvent.blocked"), "awaiting-approval": $t("values.webhookEvent.awaiting-approval"), "quarantined": $t("values.webhookEvent.quarantined"), "sla": $t("values.webhookEvent.sla"), "budget": $t("values.webhookEvent.budget"), "security": $t("values.webhookEvent.security"), "room": $t("values.webhookEvent.room"), "alert": $t("values.webhookEvent.alert"), "provider": $t("values.webhookEvent.provider"), "paused": $t("values.webhookEvent.paused") }));

export const WEBHOOK_EVENT_LABEL: Readonly<Record<string, string>> = localized(() => ({
  "failed": $t("values.webhookFilter.failed"),
  "completed": $t("values.webhookFilter.completed"),
  "blocked": $t("values.webhookFilter.blocked"),
  "paused": $t("values.webhookFilter.paused"),
  "quarantined": $t("values.webhookFilter.quarantined"),
  "sla": $t("values.webhookFilter.sla"),
  "awaiting-approval": $t("values.webhookFilter.awaiting-approval"),
  "asking": $t("values.webhookFilter.asking"),
  "budget": $t("values.webhookFilter.budget"),
  "room": $t("values.webhookFilter.room"),
  "provider": $t("values.webhookFilter.provider"),
  "alert": $t("values.webhookFilter.alert"),
  "security": $t("values.webhookFilter.security"),
  "*": $t("values.webhookFilter.all"),
}));

export function webhookEventDescriptions() {
  return Object.entries(WEBHOOK_EVENT_DESCRIPTION).map(([name, about]) => ({ name, about }));
}

export const DELIVERY_STATUS_LABEL: Readonly<Record<string, string>> = localized(() => ({ "failed": $t("values.deliveryStatus.failed"), "skipped": $t("values.deliveryStatus.skipped"), "delivered": $t("values.deliveryStatus.delivered"), "retrying": $t("values.deliveryStatus.retrying") }));

export const ISSUE_STATUS_LABEL: Readonly<Record<string, string>> = localized(() => ({ "acknowledged": $t("values.issueStatus.acknowledged"), "snoozed": $t("values.issueStatus.snoozed"), "resolved": $t("values.issueStatus.resolved") }));

export const SWITCH_LABEL: Readonly<Record<string, string>> = localized(() => ({ "on": $t("values.switch.on"), "off": $t("values.switch.off") }));

/** Where an imported skill came from (core skill-import.ts SkillSourceKind). */
export const SKILL_SOURCE_LABEL: Readonly<Record<string, string>> = localized(() => ({ "claude": $t("values.skillSource.claude"), "codex": $t("values.skillSource.codex"), "plain": $t("values.skillSource.plain") }));

export const ROLE_LABEL: Readonly<Record<string, string>> = localized(() => ({ "viewer": $t("values.role.viewer"), "editor": $t("values.role.editor"), "admin": $t("values.role.admin"), "owner": $t("values.role.owner") }));

export const PROVIDER_VERDICT_LABEL: Readonly<Record<string, string>> = localized(() => ({ "ok": $t("values.providerVerdict.ok"), "credential": $t("values.providerVerdict.credential"), "not-found": $t("values.providerVerdict.notFound"), "busy": $t("values.providerVerdict.busy"), "unreachable": $t("values.providerVerdict.unreachable"), "provider-error": $t("values.providerVerdict.providerError") }));

export const TREND_LABEL: Readonly<Record<string, string>> = localized(() => ({ "up": $t("values.trend.up"), "down": $t("values.trend.down") }));

export const LINK_KIND_LABEL: Readonly<Record<string, string>> = localized(() => ({ "consult": $t("values.linkKind.consult"), "sub-agent": $t("values.linkKind.subAgent") }));

export const FAILURE_KIND_LABEL: Readonly<Record<string, string>> = localized(() => ({ "memory": $t("values.failureKind.memory"), "cpu": $t("values.failureKind.cpu"), "disk": $t("values.failureKind.disk"), "timeout": $t("values.failureKind.timeout"), "network": $t("values.failureKind.network"), "security": $t("values.failureKind.security"), "budget": $t("values.failureKind.budget"), "check": $t("values.failureKind.check"), "model": $t("values.failureKind.model"), "credential": $t("values.failureKind.credential"), "stopped": $t("values.failureKind.stopped"), "code": $t("values.failureKind.code"), "platform": $t("values.failureKind.platform"), "other": $t("values.failureKind.other") }));

/** A platform tool's unit as the price catalogue names it, spaces as hyphens (toolUnitKey; FOL-569: extract's page,
 *  scanned page and minute of audio or video). */
export const TOOL_UNIT_LABEL: Readonly<Record<string, string>> = localized(() => ({ "call": $t("values.toolUnit.call"), "browser-minute": $t("values.toolUnit.browserMinute"), "page": $t("values.toolUnit.page"), "scanned-page": $t("values.toolUnit.scannedPage"), "minute-of-audio-or-video": $t("values.toolUnit.mediaMinute") }));
/** A catalogue unit's words in the reader's language; one not known yet, as the server sent it. */
export const toolUnitLabel = (unit: string): string => TOOL_UNIT_LABEL[unit.trim().replace(/\s+/g, "-")] ?? unit;

/** An MCP server's transport and an API's kind (the Connections pages, 6 Dec 2026). */
export const MCP_TRANSPORT_LABEL: Readonly<Record<string, string>> = localized(() => ({ "http": $t("values.mcpTransport.http"), "stdio": $t("values.mcpTransport.stdio"), "sse": $t("values.mcpTransport.sse") }));
export const API_KIND_LABEL: Readonly<Record<string, string>> = localized(() => ({ "http": $t("values.apiKind.http"), "openapi": $t("values.apiKind.openapi"), "graphql": $t("values.apiKind.graphql"), "grpc": $t("values.apiKind.grpc"), "websocket": $t("values.apiKind.websocket") }));
export const ENDPOINT_DOOR_LABEL: Readonly<Record<string, string>> = localized(() => ({ "webhook": $t("values.endpointDoor.webhook"), "email": $t("values.endpointDoor.email"), "a2a": $t("values.endpointDoor.a2a") }));

/** A sentence the platform or core writes in English, in the reader's
 *  language: matched against this area's English messages (so the English
 *  lives in messages/en alone, never in code). One it does not know is
 *  shown as written. Areas: backupItem (backups.ts), runtimeState
 *  (runtime-warm.ts), historyNote (core's history.ts). */
const PLATFORM_TEXT = localized(() => ({
  checkSkipReason: { overLimit: $t("workspace.checks-checks-panel.overLimit"), inspectFailed: $t("workspace.checks-checks-panel.inspectFailed"), readFailed: $t("workspace.checks-checks-panel.readFailed") },
  backupItem: { sourceAll: $t("values.backupItem.sourceAll"), gitHistory: $t("values.backupItem.gitHistory"), stateRuns: $t("values.backupItem.stateRuns"), storageIndex: $t("values.backupItem.storageIndex"), storageFiles: $t("values.backupItem.storageFiles"), vault: $t("values.backupItem.vault"), database: $t("values.backupItem.database"), storageBytes: $t("values.backupItem.storageBytes"), sandbox: $t("values.backupItem.sandbox"), providers: $t("values.backupItem.providers"), schedule: $t("values.backupItem.schedule") },
  runtimeState: { ready: $t("values.runtimeState.ready"), failed: $t("values.runtimeState.failed"), building: $t("values.runtimeState.building"), pending: $t("values.runtimeState.pending"), onFirstRun: $t("values.runtimeState.onFirstRun") },
  historyNote: { start: $t("values.historyNote.start") },
})) as Readonly<Record<string, Record<string, string>>>;
export function fromPlatformEnglish(area: "checkSkipReason" | "backupItem" | "runtimeState" | "historyNote", value: string): string {
  // Matched against the platform's own words, kept beside this file
  // (platform-english.json mirrors backups.ts, runtime-warm.ts and core's
  // history.ts); shown in the reader's words, product nouns included.
  const english = (platformEnglish as Record<string, Record<string, string>>)[area] ?? {};
  const key = Object.keys(english).find((k) => english[k] === value);
  return (key && PLATFORM_TEXT[area]?.[key]) || value;
}

/** A feature flag's description by its name (the platform's registry, flags.ts, is English): one it does not know is shown as the platform wrote it. */
export const FLAG_DESCRIPTION: Readonly<Record<string, string>> = localized(() => ({ "example-flag": $t("values.flagDescription.example_flag"), "beta-program": $t("values.flagDescription.beta_program"), "example-beta": $t("values.flagDescription.example_beta"), "code-run": $t("values.flagDescription.code_run") }));

/** A kind of mail by its id (core mail.ts MAIL_CATEGORIES, whose English is the API's and the CLI's). One it does not know is shown as core wrote it. */
export const MAIL_KIND: Readonly<Record<string, { label: string; about: string; why?: string }>> = localized(() => ({ "security": { label: $t("values.mail.security.label"), about: $t("values.mail.security.about"), why: $t("values.mail.security.why") }, "invites": { label: $t("values.mail.invites.label"), about: $t("values.mail.invites.about"), why: $t("values.mail.invites.why") }, "billing": { label: $t("values.mail.billing.label"), about: $t("values.mail.billing.about"), why: $t("values.mail.billing.why") }, "account": { label: $t("values.mail.account.label"), about: $t("values.mail.account.about"), why: $t("values.mail.account.why") }, "run-alerts": { label: $t("values.mail.run_alerts.label"), about: $t("values.mail.run_alerts.about") }, "approvals": { label: $t("values.mail.approvals.label"), about: $t("values.mail.approvals.about") }, "low-balance": { label: $t("values.mail.low_balance.label"), about: $t("values.mail.low_balance.about") }, "product-updates": { label: $t("values.mail.product_updates.label"), about: $t("values.mail.product_updates.about") } }));

export const CASE_STATUS_LABEL: Readonly<Record<string, string>> = localized(() => ({ open: $t("values.caseStatus.open"), pending: $t("values.caseStatus.pending"), closed: $t("values.caseStatus.closed") }));

export const CASE_SEVERITY_LABEL: Readonly<Record<string, string>> = localized(() => ({ low: $t("values.caseSeverity.low"), normal: $t("values.caseSeverity.normal"), high: $t("values.caseSeverity.high"), urgent: $t("values.caseSeverity.urgent") }));

export const CASE_CATEGORY_LABEL: Readonly<Record<string, string>> = localized(() => ({ account: $t("values.caseCategory.account"), billing: $t("values.caseCategory.billing"), technical: $t("values.caseCategory.technical"), agents: $t("values.caseCategory.agents"), models: $t("values.caseCategory.models"), security: $t("values.caseCategory.security"), other: $t("values.caseCategory.other") }));
