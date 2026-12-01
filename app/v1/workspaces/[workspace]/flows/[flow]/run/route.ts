import { contextIdProblem, runContext } from "@/lib/conversation";
import { assertSessionOwner } from "@/server/session-owner";
import { SessionChanged, projectEpoch, regTag } from "@/platform/session-owners";
import { inputsFromBody, missingText } from "@/server/run-inputs";
import { customerProblem } from "@/lib/customer";
import { assertCustomerNamed } from "@/server/customer-required";
import { MissingInput } from "@/lib/storage";
import { NextRequest, NextResponse } from "next/server";
import { errorResponse, payerOf, requirePermission, refuse, refuseWith } from "@/server/api";
import { loadFlow } from "@/lib/runner";
import { admitFlowRun, AdmissionRefused } from "@/platform/flow-admission";
import { claimRequestKey, noteRequestRun, releaseRequestKey } from "@/platform/trigger-gate";
import { wantsWait, waitAndRespond } from "@/server/wait";
import { idempotent } from "@/server/idempotency";

/** overlap: skip's answer, as it always was: 409 with the live run's id. */
function overlapRefusal(err: AdmissionRefused) {
  return refuseWith(err.message, 409, { runId: err.runId });
}

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; flow: string }> },
) {
  try {
    const { workspace, flow: flowName } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    // The project name's epoch, read before the flow is (FOL-461, Codex round 31 #3, round 32 #3): a delete between
    // here and admission is seen even when a project was made again under the name, and the flow read below is this
    // lifetime's. Under the project's lock: never a new epoch with the old project's files.
    const epoch = await projectEpoch(tenant, workspace);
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
    // FOL-162: a conversation this run is a turn of — its first step reads
    // the earlier runs of the same context (conversation.ts).
    let context: string | undefined;
    // FOL-163: storage paths the first step is handed, at agents/<name>/inputs/.
    let rawInputs: unknown;
    // FOL-168: which of the partner's own users this run is for.
    let customer: string | undefined;
    // A caller's own key for this request. A retried start call — a dropped
    // response, a proxy timeout, a CI step that ran twice — otherwise starts
    // a second run and bills for it, and nobody notices until the invoice.
    // Header or body: a retrying HTTP client finds the header easier.
    let idempotencyKey = req.headers.get("idempotency-key")?.trim() || "";
    try {
      const body = await req.json();
      if (typeof body?.task === "string") task = body.task.trim();
      if (Array.isArray(body?.tags)) tags = body.tags.map(String);
      // { from: N } starts at step N of the current flow; the steps before
      // it are recorded as skipped, not invented.
      if (body?.from !== undefined) from = Number(body.from);
      if (typeof body?.test === "boolean") test = body.test;
      if (body?.context !== undefined && body?.context !== null) {
        const problem = contextIdProblem(body.context);
        if (problem) return refuse(problem, 400);
        context = body.context as string;
      }
      rawInputs = body?.inputs;
      if (body?.customer !== undefined && body?.customer !== null) {
        const problem = customerProblem(body.customer);
        if (problem) return refuse(problem, 400);
        customer = body.customer as string;
      }
      if (!idempotencyKey && typeof body?.idempotencyKey === "string") idempotencyKey = body.idempotencyKey.trim();
    } catch {
      // empty body is fine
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
    // A turn of a registered session is its owner's alone to start (FOL-461).
    // Read only: the registration is checked again as the run is queued, and an unregistered id marked legacy only
    // then, so a start refused before it marks nothing (FOL-461, Codex).
    const authorized = context ? ((await assertSessionOwner(tenant, workspace, context, actor, "start a turn of it"))?.reg ?? null) : null;
    // Checked and resolved before the key is claimed, so a refusal leaves none.
    assertCustomerNamed(actor, customer);
    const inputs = inputsFromBody(tenant, workspace, rawInputs);
    // overlap: skip holds for a person or a key too, not only the scheduler
    // — checked inside admitFlowRun, under the same lock as the enqueue
    // (platform flow-admission.ts), so two starts at once cannot both pass.
    if (idempotencyKey) {
      // Claimed against a placeholder first: two simultaneous retries must
      // not both find nothing and both start a run. The loser is answered
      // with the winner's id, which is what a retrying client wants.
      const already = await claimRequestKey(tenant, workspace, `run:${flow.name}`, idempotencyKey, "");
      if (already !== null) {
        return NextResponse.json({
          ok: true,
          started: false,
          reason: "duplicate",
          runId: already || undefined,
          detail: `this idempotency-key already started a run of ${flow.name} — no second run`,
        });
      }
    }

    // FOL-595: who pays — the person who asked (signed in, or their own
    // `foldrun login` key); any other key starts unattributed work. Read
    // only once this request is going to make a run.
    const payer = await payerOf(tenant, actor);

    if (from > 1) {
      let run;
      try {
        run = await admitFlowRun({ tenant, workspace, flow, from, startedBy: actor.kind === "user" ? actor.name : null, test, ...(customer ? { customer } : {}), ...(payer ? { payer } : {}) });
      } catch (err) {
        if (idempotencyKey) await releaseRequestKey(tenant, workspace, `run:${flow.name}`, idempotencyKey);
        if (err instanceof AdmissionRefused && err.code === "overlap") return overlapRefusal(err);
        throw err;
      }
      if (idempotencyKey) await noteRequestRun(tenant, workspace, `run:${flow.name}`, idempotencyKey, run.id);
      if (wantsWait(req)) return waitAndRespond(req, tenant, workspace, run);
      return NextResponse.json({ ok: true, runId: run.id, steps: run.steps.length, from, test: run.test === true });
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
        steps,
        tags,
        // Who asked. Only a person: a key names an account, not a who, and a
        // gate that refused a key on self-approval grounds would be refusing
        // the whole account.
        startedBy: actor.kind === "user" ? actor.name : null,
        test,
        ...(context ? { conversation: { context: { ...runContext(context), ...(authorized ? { reg: regTag(authorized) } : {}) }, input: { text: task } }, session: { context, reg: authorized, epoch } } : {}),
        ...(inputs ? { inputs } : {}),
        ...(customer ? { customer } : {}),
        ...(payer ? { payer } : {}),
      });
    } catch (err) {
      // The claim was taken before the run existed, so two retries could not
      // both win. A start that then failed — over budget, out of funds, a
      // live run under overlap: skip — must hand it back, or every retry for
      // a day is told "duplicate" with no run behind it.
      if (idempotencyKey) await releaseRequestKey(tenant, workspace, `run:${flow.name}`, idempotencyKey);
      if (err instanceof AdmissionRefused && err.code === "overlap") return overlapRefusal(err);
      // An input deleted between the check and the hold: the run was undone.
      if (err instanceof MissingInput) return refuse(missingText(workspace, err.path), 404);
      // The session was ended or made again while this start waited: the queue undid the run.
      if (err instanceof SessionChanged) return refuse(err.message, 409);
      throw err;
    }
    if (idempotencyKey) await noteRequestRun(tenant, workspace, `run:${flow.name}`, idempotencyKey, run.id);
    // ?wait=true turns this into a request/response call — see server/wait.ts.
    if (wantsWait(req)) return waitAndRespond(req, tenant, workspace, run);
    return NextResponse.json({ ok: true, runId: run.id, steps: run.steps.length, test: run.test === true, ...(run.context ? { context: run.context.id } : {}), ...(run.inputs?.length ? { inputs: run.inputs.map((f) => f.path) } : {}), ...(run.customer ? { customer: run.customer } : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
