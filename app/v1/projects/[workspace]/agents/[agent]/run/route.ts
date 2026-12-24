import { capRefusal } from "@/lib/caps";
import { isDeepStrictEqual } from "node:util";
import { launchBudgetCeiling, launchAllowedHosts, requestedRunHosts } from "@/lib/runner";
import { runBudgetOverride } from "@/lib/run-budget";
import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { admit as admitAtDoor, Busy, type Permit } from "@/platform/admission";
import { cliLoginPerson, errorResponse, payerOf, starterOf, requirePermission, ApiError, refuse, refuseWith } from "@/server/api";
import fs from "node:fs";
import path from "node:path";
import { workspaceDir, isOneSegment, readRun, type RunRecord } from "@/lib/store";
import { newRunId } from "@/lib/runner";
import { enqueueFlowRun } from "@/platform/queue";
import { requestIdProblem, runOfRequest } from "@/platform/run-lookup";
import { adoptFilesRun, recordsOnFiles, identityMismatch, markRequestMade, releaseRequest, requestRow, requestRowsKept, reserveRequest, withRequestLock, type RunRequestIdentity } from "@/platform/run-requests";
import { opsError } from "@/lib/ops-log";
import { markArrival, wantsWait, waitAndRespond } from "@/server/wait";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { getSnapshot, SnapshotRefused } from "@/platform/snapshots";
import { contextIdProblem, conversationSummariesSupported, CONVERSATION_SUMMARIES_NEED_DATABASE, messagesBlock, runContext, SESSION_MESSAGE_LIMITS, type SessionMessage } from "@/lib/conversation";
import { asRunMessage, claimedRunOf, claimSessionMessages, freeSessionMessages, SessionMessagesUnavailable } from "@/platform/session-messages";
import { admissionProblem, admitSessionTurn, dropSessionTurn, sessionTurnOf, SessionBusy, SessionMoved } from "@/platform/session-turns";
import { sessionOwner } from "@/platform/code-sessions";
import crypto from "node:crypto";
import { inputsFromBody, missingText } from "@/server/run-inputs";
import { customerProblem } from "@/lib/customer";
import { setting } from "@/platform/settings";
import { assertCustomerNamed } from "@/server/customer-required";
import { admitCustomerNamed } from "@/platform/customers";
import { MissingInput } from "@/lib/storage";
import { agentHooks } from "@/lib/start-hooks";
import { callerOf, checkStart, doorOf } from "@/server/start-hooks";

/** What admitting one start came to: a refusal to answer as it is, a run made
 *  now, or (FOL-482) the run an earlier start under the same request id made. */
type Admitted = { refusal: Response } | { run: RunRecord; left: string[]; replayed: boolean };

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; agent: string }> },
) {
  let permit: Permit | undefined;
  try {
    const { workspace, agent } = await ctx.params;
    // When this request was let in (plan limits slice 1b: a delete after it never takes its customer).
    const authorizedAt = Date.now();
    const { tenant, actor } = await requirePermission(req, "run:start");
    // The name is one folder under agents/, never a path (30 Oct 2026): Next
    // decodes %2F in a segment, and `..%2F..%2F<tenant>%2F…` ran another
    // account's agent under this caller's run. The runner refuses it too.
    if (!isOneSegment(agent)) throw new ApiError(`invalid agent "${agent}" — an agent's folder name, not a path`, 400);
    // The body is read whole first. An empty body is a start with no task, as
    // it always was; a body that cannot be read, or is not JSON, starts
    // nothing (FOL-482, Codex): read as empty, a cut-off body that carried a
    // request id would have started a run without it, and its retry another.
    let raw: string;
    try {
      raw = await req.text();
    } catch {
      throw new ApiError("the request body could not be read — nothing was started", 400);
    }
    let body: Record<string, unknown> = {};
    if (raw.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new ApiError("the body is not JSON — nothing was started", 400);
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    }
    // FOL-703 (FOL-695 on agent runs): the hosts the run's step is held to.
    // [] is a list (no host); null is not "no list" — a caller that meant one
    // gets a 400, never an open run.
    const requestedHosts = requestedRunHosts(body.allowedHosts);
    const budget = body.budget === null ? null : runBudgetOverride(body.budget, null);
    const caps = body.caps;
    if (caps !== undefined && (!caps || typeof caps !== "object" || Array.isArray(caps))) throw capRefusal("caps", "the target's configured caps");
    const task = typeof body.task === "string" ? body.task : "";
    const test = typeof body.test === "boolean" ? body.test : undefined;
    let snapshot: string | undefined;
    if (body.snapshot !== undefined) {
      if (typeof body.snapshot !== "string" || !/^[0-9a-f]{64}$/.test(body.snapshot)) throw new ApiError("snapshot: the id POST …/snapshots answered (64 hex characters)", 400);
      snapshot = body.snapshot;
    }
    // FOL-162: the conversation this run is a turn of (conversation.ts).
    let context: string | undefined;
    if (body.context !== undefined && body.context !== null) {
      const problem = contextIdProblem(body.context);
      if (problem) throw new ApiError(problem, 400);
      context = body.context as string;
    }
    // A compaction turn: the run answers with a checkpoint summary of the
    // conversation so far, and later turns start from it (conversation.ts).
    let compact = false;
    if (body.compact !== undefined && body.compact !== null) {
      if (typeof body.compact !== "boolean") throw new ApiError("compact: true or false", 400);
      compact = body.compact;
      if (compact && !context) throw new ApiError("compact: only a turn of a conversation can be compacted — give its `context`", 400);
      // Checkpoints live in the database only: refused before any run is made.
      if (compact && !conversationSummariesSupported(tenant, workspace)) throw new ApiError(`${CONVERSATION_SUMMARIES_NEED_DATABASE} — compact is not available on this deployment`, 400);
    }
    // FOL-163: storage paths the agent is handed, at agents/<name>/inputs/.
    const rawInputs = body.inputs;
    // Session messages (19 Nov 2026): waiting messages of this conversation
    // the caller chose to include in this turn.
    let messageIds: string[] | undefined;
    if (body.messages !== undefined && body.messages !== null) {
      if (!Array.isArray(body.messages) || body.messages.some((m: unknown) => typeof m !== "string" || !/^sm-[A-Za-z0-9_-]{1,40}$/.test(m))) {
        throw new ApiError("messages: the ids of waiting session messages to include (GET …/sessions/<context>/messages?waiting=1)", 400);
      }
      if (body.messages.length > SESSION_MESSAGE_LIMITS.perTurn) throw new ApiError(`messages: at most ${SESSION_MESSAGE_LIMITS.perTurn} in one turn`, 400);
      messageIds = body.messages as string[];
    }
    // FOL-466 (messaging plan design 5, 7): this turn is the session's own cloud turn — `context` is a koder session the
    // caller owns. Admitted, the run gets session_send and the session's trusted messages mid-turn, and with
    // `replies: "platform"` its answer goes back to the trusted senders from the platform. `outside`: what the client
    // reports of the conversation so far (false only when it read nothing from outside; left out counts as outside).
    let session = false;
    let replies: "platform" | null = null;
    let startOutside: boolean | null = null;
    if (body.session !== undefined && body.session !== null) {
      if (typeof body.session !== "boolean") throw new ApiError("session: true to start this turn as the session's own (its owner only)", 400);
      session = body.session;
    }
    if (body.replies !== undefined && body.replies !== null) {
      if (body.replies !== "platform") throw new ApiError('replies: "platform" — the platform sends the turn\'s answer back to the trusted senders', 400);
      if (!session) throw new ApiError("replies: only with session: true", 400);
      replies = "platform";
    }
    if (body.outside !== undefined && body.outside !== null) {
      if (typeof body.outside !== "boolean") throw new ApiError("outside: true or false — whether the conversation took in content from outside", 400);
      if (!session) throw new ApiError("outside: only with session: true", 400);
      startOutside = body.outside;
    }
    if (session && !context) throw new ApiError("session: only a turn of a conversation — give its `context`", 400);
    if (session && compact) throw new ApiError("session: a compaction turn is not a session's turn — it holds no tools", 400);
    // FOL-168: which of the partner's own users this run is for.
    let customer: string | undefined;
    if (body.customer !== undefined && body.customer !== null) {
      const problem = customerProblem(body.customer);
      if (problem) throw new ApiError(problem, 400);
      customer = body.customer as string;
    }
    // FOL-482: the id the caller made for this start before sending it.
    let request: string | undefined;
    if (body.request !== undefined && body.request !== null) {
      const problem = requestIdProblem(body.request);
      if (problem) throw new ApiError(problem, 400);
      request = body.request as string;
    }
    // A request reservation does not hold the launch options. Use HTTP
    // idempotency for a retry whose original body must be compared.
    if (request && (requestedHosts !== undefined || budget !== undefined || caps !== undefined)) {
      const field = requestedHosts !== undefined ? "allowedHosts" : budget !== undefined ? "budget" : "caps";
      throw new ApiError(`${field} and request can't be combined yet — retry a held start with an Idempotency-Key header instead; nothing was started`, 400);
    }

    // What the caller must name holds for a retry too, before any answer.
    assertCustomerNamed(actor, customer);
    // FOL-477: the permit is taken here, before the customer is recorded, so
    // a start the door turns away records nothing (Codex review of FOL-477,
    // #6, r1 #2). Only a request id this project already knows goes on
    // without one: its replay starts nothing (and a recovery under it asks
    // again in create).
    try {
      permit = await admitAtDoor("run_start", tenant);
    } catch (err) {
      if (!(err instanceof Busy) || !request) throw err;
      // Read as the start below reads it: the request rows with the database, else the run records.
      const known = requestRowsKept() ? (await requestRow(tenant, workspace, request)) !== null : runOfRequest(tenant, workspace, request) !== null;
      if (!known) throw err;
    }
    // Recorded (or, a new end customer past the plan, refused) before a
    // request id can answer with a run it made (plan limits slice 1b).
    if (customer) await admitCustomerNamed(tenant, customer, authorizedAt);
    /** Make the run: everything a new start checks, then the queue. `id` is
     *  the run id its request row names (FOL-482), when there is one. */
    const create = async (id: string | undefined): Promise<Admitted> => {
      // FOL-477: a new start takes a permit at the door; a replayed request id
      // never reaches here, so a retry of a start that was made is never turned away.
      permit ??= await admitAtDoor("run_start", tenant);
      if (!fs.existsSync(path.join(workspaceDir(tenant, workspace), "agents", agent, "agent.md"))) {
        return { refusal: refuse(`agent ${agent} not found`, 404) };
      }
      const allowedHosts = launchAllowedHosts(tenant, workspace, [{ agent }], null, requestedHosts);
      const heldBudget = budget === undefined ? undefined
        : runBudgetOverride(body.budget, launchBudgetCeiling(tenant, workspace, `adhoc:${agent}`, agent));
      // The operator's switch (admin console): off, no held run is made — a
      // worker from before held runs would run it unheld (FOL-695). Asked
      // only where a run is made, so a replay is still answered; the queue
      // refuses it as well.
      if (allowedHosts !== undefined && setting("runs.held_hosts") !== true) {
        return { refusal: refuseWith("allowedHosts: this install has not turned on runs held to their own hosts (admin console → Runs held to their own hosts) — nothing was started", 409, { code: "held_runs_off" }) };
      }
      // A folder to work on (Part B3): only where a step runs in a sandbox that
      // can hold one, and only this workspace's own — then pinned to the run
      // before any worker can see it (platform queue.ts).
      if (snapshot) {
        if (process.env.FOLDRUN_RUN_ISOLATION !== "k8s") return { refusal: refuse("this install runs steps without the sandbox a snapshot needs (FOLDRUN_RUN_ISOLATION=k8s) — nothing was started", 409) };
        if (!(await getSnapshot(tenant, workspace, snapshot))) return { refusal: refuse(`no snapshot ${snapshot.slice(0, 12)}… in ${workspace} — send the folder again (foldrun snapshot push)`, 404) };
      }
      const inputs = inputsFromBody(tenant, workspace, rawInputs);
      // FOL-466: admitted only for the session's own owner, never a test. Checked where a run is made; the row is
      // written under the run's id before the run is queued, so its lease never reads before it exists.
      let admit: { owner: string; ownerName: string } | null = null;
      const person = session || (messageIds?.length && context) ? (actor.kind === "user" ? actor : await cliLoginPerson(tenant, actor)) : null;
      if (session && context) {
        const problem = await admissionProblem({ tenant, workspace, context, person: person?.id ?? null, test: test === true });
        if (problem) return { refusal: refuse(problem.message, problem.status) };
        admit = { owner: person!.id, ownerName: person!.name };
      }
      // A registered session's waiting messages are its owner's to put in a turn (design 1), and never in a test run,
      // which takes nothing a real turn would (design 4): a refusal here claims nothing, so they wait for that turn.
      if (messageIds?.length && context) {
        if (test === true) return { refusal: refuse("messages: a test run takes no session message — they wait for a real turn; nothing was started", 400) };
        const owner = await sessionOwner(tenant, workspace, context);
        if (owner !== null && owner !== person?.id) return { refusal: refuse(`messages: ${context} belongs to someone else — only its owner includes its messages in a turn; nothing was started`, 403) };
      }
      if (messageIds?.length && !context) return { refusal: refuse("messages: only a turn of a conversation includes them — give its `context`", 400) };
      // In/Out S3: the run.before hooks, asked where a new run is made — a replayed
      // request id or Idempotency-Key never reaches here — inside admission,
      // after foldrun's own refusals (the waiting room, Codex S3 r3). Refused,
      // no run exists: the catch below lets the claimed messages and the
      // session turn go, and the request row is released above.
      const beforeAdmit = () => checkStart({ tenant, workspace, door: doorOf(req), target: { kind: "agent", name: agent }, targetHooks: agentHooks(tenant, workspace, agent), caller: callerOf(tenant, actor), task, inputs: inputs?.map((f) => f.path), test, customer });
      // Claimed for this turn before it is made, under a token: a message is
      // taken by one turn only. All or nothing — a turn never runs with fewer
      // than the person chose without saying so.
      let claim: { token: string; messages: SessionMessage[] } | undefined;
      let left: string[] = [];
      if (messageIds?.length && context) {
        const token = `claim-${crypto.randomUUID()}`;
        // `id`: a start recovered under its request id takes again what its first attempt had bound to that run (FOL-467).
        const { taken, refused } = await claimSessionMessages(tenant, workspace, context, messageIds, token, id);
        if (refused.length) {
          await freeSessionMessages(tenant, token);
          return { refusal: refuseWith(`${refused.length === 1 ? "a message is" : `${refused.length} messages are`} no longer waiting for ${context} — read them again (GET …/sessions/${context}/messages?waiting=1); nothing was started`, 409, { refused }) };
        }
        // What fits in the turn's block goes in; the rest waits again and the
        // answer says so (`left`) — none is marked used that the agent did not
        // read (Codex, 19 Nov 2026).
        const all = taken.map(asRunMessage);
        const fit = messagesBlock(all)?.given ?? 0;
        left = all.slice(fit).map((m) => m.id);
        if (left.length) await freeSessionMessages(tenant, token, { ids: left });
        if (!fit) return { refusal: refuseWith("messages: none of them fits in one turn — nothing was started", 413, { left }) };
        claim = { token, messages: all.slice(0, fit) };
      }
      // FOL-595: who pays — the person who asked (signed in, or their own
      // `foldrun login` key, as koder's cloud jobs are); any other key starts
      // unattributed work. Read here, where a run is made, never for a
      // replay. The starter is the person too (FOL-796): a run of theirs is not approved with their own key.
      const payer = await payerOf(tenant, actor);
      // The run's id first when the turn is admitted, so its admission is written before the run can start.
      const runId = id ?? (admit ? newRunId() : undefined);
      if (admit && context && runId) {
        // One live turn per session (design 5): an earlier admitted turn still going refuses this one.
        try {
          await admitSessionTurn({ tenant, workspace, runId, context, owner: admit.owner, ownerName: admit.ownerName, replies, startOutside }, (other) => {
            const r = readRun(tenant, workspace, other);
            return r ? r.status !== "completed" && r.status !== "failed" : null;
          });
        } catch (err) {
          // Nothing is started: the messages this start claimed wait again at once, not after the claim lapses.
          if (claim) await freeSessionMessages(tenant, claim.token).catch(() => {});
          if (err instanceof SessionBusy) return { refusal: refuseWith(err.message, 409, { code: "session_busy", runId: err.runId }) };
          if (err instanceof SessionMoved) return { refusal: refuseWith(err.message, 409, { code: "session_moved" }) };
          throw err;
        }
      } else if (runId && id) {
        // A start recovered under its request id is made as asked now: an admission an earlier, interrupted attempt
        // wrote for this run id never carries over to a start that did not ask for one, or a caller who is not its owner.
        // If it cannot be removed, nothing is started: the run would otherwise take the session's messages.
        try {
          await dropSessionTurn(tenant, runId);
        } catch (err) {
          if (claim) await freeSessionMessages(tenant, claim.token).catch(() => {});
          throw err;
        }
      }
      try {
        const run = await enqueueFlowRun(
          tenant,
          workspace,
          [{ agent, instruction: task, group: 1, optional: false }],
          `adhoc:${agent}`,
          undefined,
          [],
          starterOf(actor),
          { test, budget: heldBudget, caps, ...(request ? { request } : {}), ...(runId ? { id: runId } : {}), ...(allowedHosts ? { allowedHosts } : {}), ...(snapshot ? { snapshot } : {}), ...(context ? { conversation: { context: { ...runContext(context, undefined, compact), ...(admit ? { session: true as const } : {}) }, input: { text: task } } } : {}), ...(inputs ? { inputs } : {}), ...(customer ? { customer, authorizedAt } : {}), ...(payer ? { payer } : {}), ...(claim ? { sessionMessages: { claim: claim.token, messages: claim.messages } } : {}), beforeAdmit },
        );
        return { run, left, replayed: false };
      } catch (err) {
        // Not made: its admission goes with it (a run that exists keeps it).
        if (admit && runId && !readRun(tenant, workspace, runId)) await dropSessionTurn(tenant, runId).catch(() => {});
        // Bound inside the queue before the run is queued. Freed again only
        // when no run holds them — never when it was queued and something
        // after failed, so a retry cannot hand them to a second turn.
        if (claim) {
          const token = claim.token;
          await (async () => {
            const bound = await claimedRunOf(tenant, token);
            if (bound && readRun(tenant, workspace, bound)) return;
            await freeSessionMessages(tenant, token, { bound: true });
          })().catch(() => {});
        }
        throw err;
      }
    };

    let admitted: Admitted;
    if (!request) {
      admitted = await create(undefined);
    } else {
      const req1 = request;
      const who: RunRequestIdentity = { flow: `adhoc:${agent}`, contextId: context ?? null, test: test === true, customer: customer ?? null };
      // FOL-482: one start per request id. The lookup and the create are held
      // under one lock across pods, and with the database the request row is
      // written before the run (run-requests.ts). Looked up before the agent,
      // the folder and the messages are checked: a retry after the agent was
      // renamed or the snapshot expired still gets its run back. The lock is
      // let go before any ?wait, so a retry on another pod is not held behind it.
      // What it left waiting, for a replay whose row does not say: the ids
      // this same start named, less those its run took in.
      const leftOf = (run: RunRecord, kept: string[]): string[] => {
        if (kept.length) return kept;
        const taken = new Set((run.sessionMessages ?? []).map((m) => m.id));
        return run.sessionMessages?.length ? (messageIds ?? []).filter((m) => !taken.has(m)) : [];
      };
      admitted = await withRequestLock(tenant, workspace, req1, async (): Promise<Admitted> => {
        const changedCaps = (run: RunRecord) =>
          (run.budgetFrom === "run" ? run.budgetAsked : undefined) !== budget ||
          !isDeepStrictEqual(run.runCaps ?? {}, caps === undefined ? {} : caps);
        const reused = (runId: string, what: string): Admitted => ({
          refusal: refuseWith(`request ${req1} already started ${runId}, ${what} — give each start its own request id`, 409, { runId, code: "request_reused" }),
        });
        if (!requestRowsKept()) {
          // A single machine without the database: the run records answer.
          const existing = runOfRequest(tenant, workspace, req1);
          if (existing) {
            const what = identityMismatch({ flow: existing.flow, contextId: existing.context?.id ?? null, test: existing.test === true, customer: existing.customer ?? null }, who);
            return what || changedCaps(existing) ? reused(existing.id, what || "with different caps") : { run: existing, left: leftOf(existing, []), replayed: true };
          }
          return create(undefined);
        }
        const marked = async (runId: string, left: string[] | undefined) => {
          if (!(await markRequestMade(tenant, workspace, req1, runId, left))) {
            opsError("run_request.mark_lost", new Error("no request row named the run it made"), { tenant, workspace, request: req1, runId });
          }
        };
        let row = (await requestRow(tenant, workspace, req1)) ?? (await adoptFilesRun(tenant, workspace, req1));
        if (!row) {
          const id = newRunId();
          row = await reserveRequest(tenant, workspace, req1, id, who);
          if (row.runId === id) {
            let made: Admitted;
            try {
              made = await create(id);
            } catch (err) {
              // Failed with no record left: an unmade row is free for a retry
              // (the queue's own rollback already freed its row, deleteRun
              // {undone}); a tombstone is never released here.
              if (!readRun(tenant, workspace, id)) await releaseRequest(tenant, workspace, req1, id).catch(() => {});
              throw err;
            }
            if ("refusal" in made) await releaseRequest(tenant, workspace, req1, id).catch(() => {});
            else await marked(id, made.left);
            return made;
          }
          // Another copy wrote it first though this one held the lock (its
          // lock's connection was lost): fall through and answer with its row.
        }
        const what = identityMismatch(row, who);
        if (what) return reused(row.runId, what);
        const run = readRun(tenant, workspace, row.runId);
        if (run) {
          // The record must be this start's: a run id is never reused, and a
          // record without this request is not answered as if it were.
          if (run.request !== req1) throw new Error(`run ${row.runId} does not carry request ${req1}`);
          if (changedCaps(run)) return reused(run.id, "with different caps");
          if (!row.made) await marked(row.runId, undefined);
          return { run, left: leftOf(run, row.left), replayed: true };
        }
        // The record is not there: read the row again, so a run deleted after
        // the first read (its delete marks the row made, and housekeeping may
        // have pruned that since) is answered as gone, never made again.
        const again = await requestRow(tenant, workspace, req1);
        if (again && again.runId === row.runId && !again.made) row = again;
        else row = { ...row, made: true };
        if (row.made) {
          return { refusal: refuseWith(`request ${req1} started ${row.runId}, which is no longer kept (deleted, or past how long runs are kept) — nothing was started`, 410, { runId: row.runId, code: "request_run_gone" }) };
        }
        // Reserved, not made: the start that reserved it stopped between the
        // two (a crash), or lost its lock. Made now under the id its row
        // names; holding the fenced lock, this write wins and a stale holder's
        // is refused. A recovery never releases the row — only the attempt
        // that wrote it does. Not while the workspace's records are still
        // files (its import pending): those writes are not fenced, so the
        // start stays pending until they are.
        if (recordsOnFiles(tenant, workspace)) {
          const res = refuseWith(`request ${req1} is still being started as ${row.runId} — ask again in a moment`, 409, { runId: row.runId, code: "request_pending" });
          res.headers.set("retry-after", "30");
          res.headers.set(NO_REPLAY_HEADER, "1");
          return { refusal: res };
        }
        const runId = row.runId;
        let made: Admitted;
        try {
          made = await create(runId);
        } catch (err) {
          if (!readRun(tenant, workspace, runId)) await releaseRequest(tenant, workspace, req1, runId).catch(() => {});
          throw err;
        }
        if ("refusal" in made) await releaseRequest(tenant, workspace, req1, runId).catch(() => {});
        else await marked(runId, made.left);
        return made;
      });
    }
    await permit?.release();
    if ("refusal" in admitted) return admitted.refusal;
    const { run, left, replayed } = admitted;
    // FOL-466: whether this run is the session's admitted turn, and who answers its senders — on every answer shape,
    // replayed too, so a client never answers them itself as well as the platform.
    // A lookup that fails is an error, never an answer without `session`: the client would then answer the senders
    // itself while the platform does too. Its retry under the same request id is answered from the same run.
    const turn = run.context?.session === true ? await sessionTurnOf(tenant, run.id) : null;
    // What the answer says, the same whether the run was made now or found.
    const receipt = {
      ...(run.request ? { request: run.request } : {}),
      ...(replayed ? { replayed: true } : {}),
      ...(run.sessionMessages?.length ? { messages: run.sessionMessages.map((m) => m.id) } : {}),
      ...(left.length ? { left } : {}),
      // A compaction turn says so on every answer, waited or not: a client tells an older platform by its absence.
      ...(run.context?.compaction === true ? { compact: true } : {}),
      // FOL-703: the hosts it is held to, on every answer shape: a client
      // that sent a list and reads none back is talking to a platform that
      // did not hold it.
      ...(run.allowedHosts ? { allowedHosts: run.allowedHosts } : {}),
      ...(run.budgetFrom === "run" ? { budget: run.budgetAsked } : {}),
      ...(body.budget !== undefined || caps !== undefined ? { launchCapsHeld: true } : {}),
      ...(turn ? { session: { turn: true, replies: turn.replies } } : {}),
    };
    if (wantsWait(req)) return await waitAndRespond(req, tenant, workspace, run, actor, receipt);
    return versionedJson(req, publicBody(req, { ok: true, runId: run.id, test: run.test === true, ...(run.snapshot ? { snapshot: run.snapshot.id } : {}), ...(run.context ? { context: run.context.id } : {}), ...(run.inputs?.length ? { inputs: run.inputs.map((f) => f.path) } : {}), ...(run.customer ? { customer: run.customer } : {}), ...receipt }));
  } catch (err) {
    if (err instanceof SessionMessagesUnavailable) return refuse(err.message, 503);
    // The folder went between the check and the pin: the run was undone.
    if (err instanceof SnapshotRefused) return refuse(err.message, 404);
    // An input deleted between the check and the hold: the run was undone.
    if (err instanceof MissingInput) return refuse(missingText("this project", err.path), 404);
    return errorResponse(err, req);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  // A ?wait is counted from here (server/wait.ts WAIT_MAX_S).
  markArrival(args[0]);
  return idempotent(args[0], () => postOnce(...args));
}
