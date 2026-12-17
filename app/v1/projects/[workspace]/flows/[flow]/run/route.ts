import { capRefusal } from "@/lib/caps";
import { isDeepStrictEqual } from "node:util";
import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { contextIdProblem, runContext } from "@/lib/conversation";
import { flowStartHooks } from "@/lib/start-hooks";
import { inputsFromBody, missingText } from "@/server/run-inputs";
import { customerProblem } from "@/lib/customer";
import { runBudgetOverride } from "@/lib/run-budget";
import { readRun, rewindReachableSteps } from "@/lib/store";
import { setting } from "@/platform/settings";
import { assertCustomerNamed } from "@/server/customer-required";
import { MissingInput } from "@/lib/storage";
import { NextRequest, NextResponse } from "next/server";
import { admit, Busy, type Permit } from "@/platform/admission";
import { errorResponse, payerOf, starterOf, requirePermission, refuse, refuseWith } from "@/server/api";
import { launchAllowedHosts, loadFlow, requestedRunHosts } from "@/lib/runner";
import { admitFlowRun, AdmissionRefused } from "@/platform/flow-admission";
import { claimRequestKey, noteRequestRun, releaseRequestKey } from "@/platform/trigger-gate";
import { markArrival, wantsWait, waitAndRespond } from "@/server/wait";
import { idempotent } from "@/server/idempotency";
import { runLeftBy } from "@/platform/queue";
import { callerOf, checkStart, doorOf } from "@/server/start-hooks";

/** overlap: skip's answer, as it always was: 409 with the live run's id. */
function overlapRefusal(err: AdmissionRefused) {
  return refuseWith(err.message, 409, { runId: err.runId });
}

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; flow: string }> },
) {
  let permit: Permit | undefined;
  try {
    const { workspace, flow: flowName } = await ctx.params;
    // When this request was let in (plan limits slice 1b: an account deleted after it never takes its customer).
    const authorizedAt = Date.now();
    const { tenant, actor } = await requirePermission(req, "run:start");
    const flow = loadFlow(tenant, workspace, flowName);
    if (!flow) return refuse(`flow ${flowName} not found`, 404);
    if (flow.steps.length === 0) {
      return refuse(`flow ${flowName} has no steps`, 400);
    }
    // A run-level task (CLI --task / dashboard input) is delivered to the
    // first step; output passing carries it down the chain from there.
    let task = "";
    let tags: string[] = [];
    let from = 1;
    // { test: true } makes this a test run — see runs.md "Test runs". Left
    // out, the platform decides (a preview workspace's runs are tests).
    let test: boolean | undefined;
    // FOL-668: { fresh: true } runs every reuse: step, looking nothing up; its answers are still kept.
    let fresh = false;
    // FOL-162: a conversation this run is a turn of — its first step reads
    // the earlier runs of the same context (conversation.ts).
    let context: string | undefined;
    // FOL-163: storage paths the first step is handed, at agents/<name>/inputs/.
    let rawInputs: unknown;
    // FOL-168: which of the partner's own users this run is for.
    let customer: string | undefined;
    // FOL-695: the hosts every step of the run is held to. [] is a list.
    let allowedHosts: string[] | undefined;
    // A start may tighten the flow's budget.
    let requestedHosts: string[] | null | undefined;
    let budget: number | null | undefined;
    let rawBudget: unknown;
    let caps: unknown;
    // A caller's own key for this request. A retried start call — a dropped
    // response, a proxy timeout, a CI step that ran twice — otherwise starts
    // a second run and bills for it, and nobody notices until the invoice.
    // Header or body: a retrying HTTP client finds the header easier.
    let idempotencyKey = req.headers.get("idempotency-key")?.trim() || "";
    // Read whole first: an empty body is a start with no task, as it always
    // was; one that is not JSON starts nothing (FOL-695, Codex) — read as
    // empty, a mistyped allowedHosts would have started a run held to nothing.
    let raw = "";
    try {
      raw = await req.text();
    } catch {
      return refuse("the request body could not be read — nothing was started", 400);
    }
    if (raw.trim()) {
      try {
        JSON.parse(raw);
      } catch {
        return refuse("the body is not JSON — nothing was started", 400);
      }
    }
    try {
      const body = raw.trim() ? JSON.parse(raw) : {};
      requestedHosts = requestedRunHosts(body?.allowedHosts);
      rawBudget = body?.budget;
      budget = rawBudget === null ? null : runBudgetOverride(rawBudget, null);
      caps = body?.caps;
      if (caps !== undefined && (!caps || typeof caps !== "object" || Array.isArray(caps))) throw capRefusal("caps", "the target's configured caps");
      if (typeof body?.task === "string") task = body.task.trim();
      if (Array.isArray(body?.tags)) tags = body.tags.map(String);
      // { from: N } starts at step N of the current flow; the steps before
      // it are recorded as skipped, not invented.
      if (body?.from !== undefined) from = Number(body.from);
      if (typeof body?.test === "boolean") test = body.test;
      if (body?.fresh !== undefined && body?.fresh !== null) {
        if (typeof body.fresh !== "boolean") return refuse("fresh: true or false", 400);
        fresh = body.fresh;
      }
      if (body?.context !== undefined && body?.context !== null) {
        const problem = contextIdProblem(body.context);
        if (problem) return refuse(problem, 400);
        context = body.context as string;
      }
      if (body?.compact !== undefined && body?.compact !== null) {
        // A compaction turn is one agent's step: a flow has none (conversation.ts).
        return refuse("compaction is for agent runs — send compact to POST …/agents/<agent>/run", 400);
      }
      rawInputs = body?.inputs;
      if (body?.customer !== undefined && body?.customer !== null) {
        const problem = customerProblem(body.customer);
        if (problem) return refuse(problem, 400);
        customer = body.customer as string;
      }
      if (!idempotencyKey && typeof body?.idempotencyKey === "string") idempotencyKey = body.idempotencyKey.trim();
    } catch (err) {
      return errorResponse(err, req);
    }
    const lastStep = Math.max(...flow.steps.map((s) => s.group));
    if (!Number.isInteger(from) || from < 1 || from > lastStep) {
      return refuse(`from must be a step number between 1 and ${lastStep}`, 400);
    }
    if (from > 1 && task) {
      // The task would be stapled to a step that never runs — refuse rather
      // than silently lose it. Checked before the key is claimed, so a
      // refused request never leaves a claim behind.
      return refuse("task and from can't be combined: the task goes to step 1, which from skips", 400);
    }
    if (from > 1 && context) {
      return refuse("context and from can't be combined: the conversation goes to step 1, which from skips", 400);
    }
    if (from > 1 && Array.isArray(rawInputs) && rawInputs.length) {
      return refuse("inputs and from can't be combined: the inputs go to step 1, which from skips", 400);
    }
    // Checked and resolved before the key is claimed, so a refusal leaves none.
    assertCustomerNamed(actor, customer);
    const inputs = inputsFromBody(tenant, workspace, rawInputs);
    // overlap: skip holds for a person or a key too, not only the scheduler
    // — checked inside admitFlowRun, under the same lock as the enqueue
    // (platform flow-admission.ts), so two starts at once cannot both pass.
    // FOL-477: a new start takes a permit at the door, before its key is
    // claimed, so no other start ever sees the claim of one the door turns
    // away (Codex r1 #3). Turned away with a key, the key still answers: a
    // retry of a start that was made gets its run (Codex #7); a key nobody
    // has used is given straight back.
    let busy: Busy | null = null;
    try {
      permit = await admit("run_start", tenant);
    } catch (err) {
      if (!(err instanceof Busy) || !idempotencyKey) throw err;
      busy = err;
    }
    if (idempotencyKey) {
      // Claimed against a placeholder first: two simultaneous retries must
      // not both find nothing and both start a run. The loser is answered
      // with the winner's id, which is what a retrying client wants.
      const already = await claimRequestKey(tenant, workspace, `run:${flow.name}`, idempotencyKey, "");
      if (busy && already === null) {
        await releaseRequestKey(tenant, workspace, `run:${flow.name}`, idempotencyKey);
        throw busy;
      }
      // FOL-695: a retry must not be answered with a run held to other hosts
      // (or to none) — absent and [] differ. A start still in flight cannot
      // be compared yet: the caller retries.
      const earlier = already ? readRun(tenant, workspace, already) : null;
      if (already !== null) {
        const same = (a: string[] | undefined, b: string[] | undefined) => (a === undefined) === (b === undefined) && JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
        if (!already && requestedHosts !== undefined) return refuse(`this idempotency-key is starting a run of ${flow.name} already — retry in a moment`, 409);
        if (earlier && (requestedHosts === null || !same(earlier.allowedHosts, requestedHosts))) return refuse(`this idempotency-key already started a run of ${flow.name} with other allowedHosts — use a new key for a different list`, 409);
        // FOL-669: compared with what the first start ASKED (budgetAsked:
        // absent, null or an amount), never with the budget a raise moved since.
        if (!already && caps !== undefined) return refuse(`this idempotency-key is starting a run of ${flow.name} already — retry in a moment`, 409);
        if (earlier && !isDeepStrictEqual(earlier.runCaps ?? {}, caps === undefined ? {} : caps)) return refuse("this idempotency-key already started a run with different caps", 409);
        if (!already && budget !== undefined) return refuse(`this idempotency-key is starting a run of ${flow.name} already — retry in a moment`, 409);
        if (earlier && (earlier.budgetFrom === "run" ? earlier.budgetAsked : undefined) !== budget) return refuse(`this idempotency-key already started a run of ${flow.name} with another budget — use a new key for a different budget`, 409);
      }
      if (already !== null) {
        return NextResponse.json({
          ok: true,
          started: false,
          reason: "duplicate",
          runId: already || undefined,
          ...(earlier?.allowedHosts ? { allowedHosts: earlier.allowedHosts } : {}),
          ...(earlier && (rawBudget !== undefined || caps !== undefined) ? { launchCapsHeld: true } : {}),
          detail: `this idempotency-key already started a run of ${flow.name} — no second run`,
        });
      }
    }

    // A replay used the original options above. Only a new start checks today's policies.
    try {
      budget = runBudgetOverride(rawBudget, flow.budget);
      allowedHosts = launchAllowedHosts(tenant, workspace, rewindReachableSteps(flow.steps, step => step.group >= from), flow, requestedHosts);
      if (allowedHosts !== undefined && setting("runs.held_hosts") !== true) {
        if (idempotencyKey) await releaseRequestKey(tenant, workspace, `run:${flow.name}`, idempotencyKey);
        return refuseWith("allowedHosts: this install has not turned on runs held to their own hosts (admin console → Runs held to their own hosts) — nothing was started", 409, { code: "held_runs_off" });
      }
    } catch (err) {
      if (idempotencyKey) await giveBackKey(tenant, workspace, flow.name, idempotencyKey, err);
      throw err;
    }
    const launchReceipt = rawBudget !== undefined || caps !== undefined ? { launchCapsHeld: true } : {};

    // In/Out S3: the run.before hooks, asked inside admission once this request
    // is making a new run — a replay was answered above and never asks
    // again; overlap and foldrun's other refusals come first (Codex S3 r2).
    // Refused, the key is handed back (nothing was made, giveBackKey) and the
    // refusal is not kept for it.
    const beforeCreate = () => checkStart({ tenant, workspace, door: doorOf(req), target: { kind: "flow", name: flow.name }, targetHooks: flowStartHooks(flow), caller: callerOf(tenant, actor), task, inputs: inputs?.map((f) => f.path), test, customer, from });

    // FOL-595: who pays — the person who asked (signed in, or their own
    // `foldrun login` key); any other key starts unattributed work. Read
    // only once this request is going to make a run.
    const payer = await payerOf(tenant, actor);

    if (from > 1) {
      let run;
      try {
        run = await admitFlowRun({ tenant, workspace, flow, from, caps, startedBy: starterOf(actor), test, ...(fresh ? { fresh: true } : {}), ...(customer ? { customer, authorizedAt } : {}), ...(payer ? { payer } : {}), ...(allowedHosts ? { allowedHosts } : {}), ...(budget !== undefined ? { budget } : {}), beforeCreate });
      } catch (err) {
        if (idempotencyKey) await giveBackKey(tenant, workspace, flow.name, idempotencyKey, err);
        if (err instanceof AdmissionRefused && err.code === "overlap") return overlapRefusal(err);
        throw err;
      }
      if (idempotencyKey) await noteRequestRun(tenant, workspace, `run:${flow.name}`, idempotencyKey, run.id);
      await permit?.release();
      if (wantsWait(req)) return await waitAndRespond(req, tenant, workspace, run, actor, { ...launchReceipt, ...(run.allowedHosts ? { allowedHosts: run.allowedHosts } : {}) });
      return versionedJson(req, publicBody(req, { ok: true, ...launchReceipt, runId: run.id, steps: run.steps.length, from, test: run.test === true, ...(run.allowedHosts ? { allowedHosts: run.allowedHosts } : {}), ...(run.budgetFrom === "run" ? { budget: run.budgetUsd ?? null } : {}) }));
    }
    const steps = task
      ? flow.steps.map((s, i) =>
          i === 0 ? { ...s, instruction: `${s.instruction}\n\n<run_task>\n${task}\n</run_task>` } : s,
        )
      : flow.steps;
    let run;
    try {
      run = await admitFlowRun({
        tenant,
        workspace,
        flow,
        caps,
        steps,
        tags,
        // Who asked: a person, or the person behind their own `foldrun login`
        // key — so that key cannot approve this run (FOL-796). Any other key
        // names an account, not a who.
        startedBy: starterOf(actor),
        test,
        ...(fresh ? { fresh: true } : {}),
        ...(context ? { conversation: { context: runContext(context), input: { text: task } } } : {}),
        ...(inputs ? { inputs } : {}),
        ...(customer ? { customer, authorizedAt } : {}),
        ...(payer ? { payer } : {}),
        ...(allowedHosts ? { allowedHosts } : {}),
        ...(budget !== undefined ? { budget } : {}),
        beforeCreate,
      });
    } catch (err) {
      // The claim was taken before the run existed, so two retries could not
      // both win. A start that then failed — over budget, out of funds, a
      // live run under overlap: skip — must hand it back, or every retry for
      // a day is told "duplicate" with no run behind it. A start whose queue
      // write could not be confirmed left its run for the reconciler: the key
      // stays on that run, or the retry starts a second (FOL-729).
      if (idempotencyKey) await giveBackKey(tenant, workspace, flow.name, idempotencyKey, err);
      if (err instanceof AdmissionRefused && err.code === "overlap") return overlapRefusal(err);
      // An input deleted between the check and the hold: the run was undone.
      if (err instanceof MissingInput) return refuse(missingText(workspace, err.path), 404);
      throw err;
    }
    if (idempotencyKey) await noteRequestRun(tenant, workspace, `run:${flow.name}`, idempotencyKey, run.id);
    // ?wait=true turns this into a request/response call — see server/wait.ts.
    await permit?.release();
    if (wantsWait(req)) return await waitAndRespond(req, tenant, workspace, run, actor, { ...launchReceipt, ...(run.allowedHosts ? { allowedHosts: run.allowedHosts } : {}) });
    return versionedJson(req, publicBody(req, { ok: true, ...launchReceipt, runId: run.id, steps: run.steps.length, test: run.test === true, ...(run.context ? { context: run.context.id } : {}), ...(run.inputs?.length ? { inputs: run.inputs.map((f) => f.path) } : {}), ...(run.customer ? { customer: run.customer } : {}), ...(run.allowedHosts ? { allowedHosts: run.allowedHosts } : {}), ...(run.budgetFrom === "run" ? { budget: run.budgetUsd ?? null } : {}) }));
  } catch (err) {
    return errorResponse(err, req);
  } finally {
    await permit?.release();
  }
}

/** A failed start hands its key back, unless it left a run behind (FOL-729). */
async function giveBackKey(tenant: string, workspace: string, flow: string, key: string, err: unknown): Promise<void> {
  const left = runLeftBy(err);
  if (left) await noteRequestRun(tenant, workspace, `run:${flow}`, key, left);
  else await releaseRequestKey(tenant, workspace, `run:${flow}`, key);
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  // A ?wait is counted from here (server/wait.ts WAIT_MAX_S).
  markArrival(args[0]);
  return idempotent(args[0], () => postOnce(...args));
}
