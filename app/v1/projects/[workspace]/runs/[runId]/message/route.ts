import { atConflict, atOf, indexOrDigits, publicBody } from "@/server/public-names";
import { NO_STEP_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";
// Say something to a running agent. The message waits in the step's inbox
// and reaches the model after its next tool call, as context — it never
// changes the step's tools or permissions. Only a running step can be
// written to: a finished one has nobody to read it.
//
// Which step: `step` (its index in run.steps). Left out, the only running
// step; with several running (a parallel group) and none named, 400 listing
// them — a message meant for one must not be read by its sibling.

import { sharedRunRefusal } from "@/server/shared-agent";
import { NextRequest } from "next/server";
import { actorOf, errorResponse, requirePermission, refuse, versionedRefusal } from "@/server/api";
import { sessionTurnRefusal } from "@/server/session-turn-guard";
import { readRun } from "@/lib/store";
import { MESSAGE_MAX, postMessage } from "@/platform/operator-store";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string; runId: string }> }) {
  try {
    const { workspace, runId } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    const body = (await jsonObject(req, { optional: true })) as { text?: unknown; at?: unknown; agent?: unknown; step?: unknown };
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return refuse("expected { text, at? } or { text, agent? }", 400);
    if (text.length > MESSAGE_MAX) return refuse(`a message is at most ${MESSAGE_MAX} characters`, 413);
    const run = readRun(tenant, workspace, runId);
    if (!run) return refuse("run not found", 404);
    const shared = await sharedRunRefusal(req, run, { write: true });
    if (shared) return shared;
    // A koder session's own cloud turn (FOL-466): only its owner speaks to it as the person.
    const notOwner = await sessionTurnRefusal(tenant, actor, run);
    if (notOwner) return notOwner;
    if (run.status !== "running") {
      return refuse(`the run is ${run.status} — only a running agent can be written to`, 409);
    }
    const running = run.steps.flatMap((s, i) => (s.status === "running" ? [{ step: i, agent: s.agent }] : []));
    // The refusals' list of running agents, in the caller's names (`at`, or
    // `step` for an older pin). Kept for an Idempotency-Key like any answer:
    // a retry after one of the agents stopped is told the same, and the
    // message is not delivered then (Codex r3); the replay renders the list
    // in the retry's own names (server/idempotency.ts).
    const why = (message: string, status: number) => versionedRefusal(req, message, status, publicBody(req, { running }) as Record<string, unknown>);
    // Which one: `at` (its index in the run, from 0), else `agent` (the
    // running agent of that name), else the older `step` (an index, or its digits).
    const conflict = atConflict(body, indexOrDigits);
    if (conflict) return refuse(conflict, 400);
    // A selector that was sent is used or refused — never dropped for the
    // run-wide inbox, which the next agent would read (Codex r2, 13 Dec 2026).
    // A pin before 2026-12-14 keeps what it had: a null `step` read as left
    // out. `at` is new, so a null there is refused at every pin (Codex r6).
    if (body.at === null || (body.step === null && !pinnedBefore(req, NO_STEP_VERSION))) return refuse("at is a whole number from 0: the running agent's index in the run", 400);
    if (body.agent !== undefined && (typeof body.agent !== "string" || body.agent.trim() === "")) return refuse("agent is the running agent's name", 400);
    const asked = atOf(body);
    const named = (asked !== undefined && asked !== null) || (typeof body.agent === "string" && body.agent !== "");
    let step: number;
    if (asked !== undefined && asked !== null) {
      const n = typeof asked === "number" ? asked : typeof asked === "string" && /^\d+$/.test(asked) ? Number(asked) : NaN;
      if (!Number.isInteger(n) || n < 0 || n >= run.steps.length) {
        return why(`nothing at ${String(asked)} in this run`, 400);
      }
      if (typeof body.agent === "string" && body.agent !== run.steps[n].agent) {
        return why(`at ${n} is ${run.steps[n].agent}, not ${body.agent}`, 400);
      }
      if (run.steps[n].status !== "running") {
        return why(`${run.steps[n].agent} at ${n} is ${run.steps[n].status} — only a running agent can be written to`, 409);
      }
      step = n;
    } else if (typeof body.agent === "string" && body.agent) {
      const named = running.filter((r) => r.agent === body.agent);
      if (named.length === 0) return why(`${body.agent} is not running in this run right now`, 409);
      if (named.length > 1) return why(`${named.length} copies of ${body.agent} are running — say which with { at }: ${named.map((r) => r.step).join(", ")}`, 400);
      step = named[0].step;
    } else if (running.length === 1) {
      step = running[0].step;
    } else if (running.length === 0) {
      return why("no agent is running right now — try again once one starts", 409);
    } else {
      return why(`${running.length} agents are running — say which with { at } or { agent }: ${running.map((r) => `${r.step} (${r.agent})`).join(", ")}`, 400);
    }
    // Named (`at`, `agent`, `step`) or one of several running: that agent's
    // own inbox, which only a lease naming it reads — so neither a sibling
    // nor the agent after it takes a message meant for this one. Nothing
    // named and one agent running: the run-level inbox, which that agent
    // reads whatever its lease carries.
    // A pin before 2026-12-14 keeps its routing (Codex r4): one agent running
    // is the run-level inbox even when named, as it always was — a lease that
    // names no index drains only that one.
    // Only what an older pin could send keeps it — the older `step`, or
    // nothing named; `at` and `agent` are new and always reach that
    // agent's own inbox (Codex r6), so a message named for one agent is
    // never read by the one after it.
    const newSelector = (body.at !== undefined && body.at !== null) || (typeof body.agent === "string" && body.agent !== "");
    const own = running.length > 1 || newSelector || (named && !pinnedBefore(req, NO_STEP_VERSION));
    const message = await postMessage(tenant, runId, text, await actorOf(req), own ? step : undefined);
    return versionedJson(req, publicBody(req, { ok: true, step, message }));
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
