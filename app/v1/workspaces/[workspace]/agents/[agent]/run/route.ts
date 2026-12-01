import { NextRequest, NextResponse } from "next/server";
import { errorResponse, payerOf, requirePermission, ApiError, refuse, refuseWith } from "@/server/api";
import fs from "node:fs";
import path from "node:path";
import { workspaceDir, isOneSegment, readRun, type RunRecord } from "@/lib/store";
import { newRunId } from "@/lib/runner";
import { enqueueFlowRun } from "@/platform/queue";
import { requestIdProblem, runOfRequest } from "@/platform/run-lookup";
import { adoptFilesRun, recordsOnFiles, identityMismatch, markRequestMade, releaseRequest, requestRow, requestRowsKept, reserveRequest, withRequestLock, type RunRequestIdentity } from "@/platform/run-requests";
import { opsError } from "@/lib/ops-log";
import { wantsWait, waitAndRespond } from "@/server/wait";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { getSnapshot, SnapshotRefused } from "@/platform/snapshots";
import { contextIdProblem, messagesBlock, runContext, SESSION_MESSAGE_LIMITS, type SessionMessage } from "@/lib/conversation";
import { asRunMessage, claimedRunOf, claimSessionMessages, freeSessionMessages, SessionMessagesUnavailable } from "@/platform/session-messages";
import crypto from "node:crypto";
import { inputsFromBody, missingText } from "@/server/run-inputs";
import { customerProblem } from "@/lib/customer";
import { assertCustomerNamed } from "@/server/customer-required";
import { MissingInput } from "@/lib/storage";
import { assertRegStill, assertSessionOwner, principalOf } from "@/server/session-owner";
import { SessionChanged, projectEpoch, regTag } from "@/platform/session-owners";

/** What admitting one start came to: a refusal to answer as it is, a run made
 *  now, or (FOL-482) the run an earlier start under the same request id made. */
type Admitted = { refusal: Response } | { run: RunRecord; left: string[]; replayed: boolean };

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; agent: string }> },
) {
  try {
    const { workspace, agent } = await ctx.params;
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
    // FOL-163: storage paths the agent is handed, at agents/<name>/inputs/.
    const rawInputs = body.inputs;
    // Session messages (19 Nov 2026): waiting messages of this conversation
    // the caller chose to include in this turn.
    let messageIds: string[] | undefined;
    // Of those, the ones in only by a grant (no person said yes): checked again once claimed (FOL-461).
    let trustedIds: Set<string> | undefined;
    if (body.messages !== undefined && body.messages !== null) {
      // An id, or `{id, trusted: true}` for one in only because this session trusts its sender (no person said
      // yes to it): checked in the claim itself. An object, so a platform from before FOL-461 refuses the whole
      // request (400, nothing started) rather than take it unchecked (Codex).
      const ID = /^sm-[A-Za-z0-9_-]{1,40}$/;
      const idOf = (m: unknown) => (typeof m === "string" ? m : m && typeof m === "object" && (m as { trusted?: unknown }).trusted === true ? (m as { id?: unknown }).id : undefined);
      if (!Array.isArray(body.messages) || body.messages.some((m: unknown) => { const id = idOf(m); return typeof id !== "string" || !ID.test(id); })) {
        throw new ApiError("messages: the ids of waiting session messages to include (GET …/sessions/<context>/messages?waiting=1), each an id or {id, trusted: true}", 400);
      }
      if (body.messages.length > SESSION_MESSAGE_LIMITS.perTurn) throw new ApiError(`messages: at most ${SESSION_MESSAGE_LIMITS.perTurn} in one turn`, 400);
      messageIds = [...new Set((body.messages as unknown[]).map((m) => idOf(m) as string))];
      trustedIds = new Set((body.messages as unknown[]).filter((m) => typeof m !== "string").map((m) => idOf(m) as string));
    }
    if (body.trusted !== undefined) throw new ApiError("trusted: name them in `messages` as {id, trusted: true}", 400);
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
    // What the caller must name holds for a retry too, before any answer.
    assertCustomerNamed(actor, customer);
    // A turn of a registered session is its owner's alone to start, or to find again by its request id (FOL-461). Read
    // only: the registration it names (`authorized`, null for nobody's) is checked again in the claim's statement and
    // as the run becomes visible (the queue), and an unregistered id is marked legacy only then (Codex).
    // The project name's epoch, read before any check: a delete between here and admission is seen even when a
    // project was made again under the name (FOL-461, Codex round 31 #3).
    const epoch = context ? await projectEpoch(tenant, workspace) : 0;
    const authorized = context ? ((await assertSessionOwner(tenant, workspace, context, actor, "start a turn of it"))?.reg ?? null) : null;
    // Who started it, as a flow run records it (FOL-461: agent runs said nobody). A label only, so best effort, as the
    // payer is: a person lookup that fails names the key, never refuses the start (a session's owner check above fails
    // closed on its own).
    const startedBy = actor.kind === "user" ? actor.name : actor.origin === "cli-login" ? await principalOf(tenant, actor).then((p) => p.name, () => actor.name) : null;

    /** Make the run: everything a new start checks, then the queue. `id` is
     *  the run id its request row names (FOL-482), when there is one. */
    const create = async (id: string | undefined): Promise<Admitted> => {
      if (!fs.existsSync(path.join(workspaceDir(tenant, workspace), "agents", agent, "agent.md"))) {
        return { refusal: refuse(`agent ${agent} not found`, 404) };
      }
      // A folder to work on (Part B3): only where a step runs in a sandbox that
      // can hold one, and only this workspace's own — then pinned to the run
      // before any worker can see it (platform queue.ts).
      if (snapshot) {
        if (process.env.FOLDRUN_RUN_ISOLATION !== "k8s") return { refusal: refuse("this install runs steps without the sandbox a snapshot needs (FOLDRUN_RUN_ISOLATION=k8s) — nothing was started", 409) };
        if (!(await getSnapshot(tenant, workspace, snapshot))) return { refusal: refuse(`no snapshot ${snapshot.slice(0, 12)}… in ${workspace} — send the folder again (foldrun snapshot push)`, 404) };
      }
      const inputs = inputsFromBody(tenant, workspace, rawInputs);
      if (messageIds?.length && !context) return { refusal: refuse("messages: only a turn of a conversation includes them — give its `context`", 400) };
      // A test run neither sends nor takes (FOL-461): refused before anything is claimed.
      if (messageIds?.length && test) return { refusal: refuse("messages: a test run takes no session messages — leave out `test` or `messages`", 400) };
      // Claimed for this turn before it is made, under a token: a message is
      // taken by one turn only. All or nothing — a turn never runs with fewer
      // than the person chose without saying so.
      let claim: { token: string; messages: SessionMessage[] } | undefined;
      let left: string[] = [];
      if (messageIds?.length && context) {
        const token = `claim-${crypto.randomUUID()}`;
        // In by a grant: checked in the claim's own statement, by the rule the waiting list's `auto` follows; one that
        // no longer meets it takes nothing at all (FOL-461, Codex).
        const { taken, refused, untrusted } = await claimSessionMessages(tenant, workspace, context, messageIds, token, { trusted: [...(trustedIds ?? [])], allOrNone: true, reg: authorized });
        if (untrusted.length) {
          return { refusal: refuseWith(`${untrusted.length === 1 ? "a message is" : `${untrusted.length} messages are`} no longer from a session ${context} trusts — they wait to be asked about; nothing was started`, 409, { untrusted }) };
        }
        if (refused.length) {
          await freeSessionMessages(tenant, token);
          // Taken nothing because the session is not the one checked: say that, not "no longer waiting".
          await assertRegStill(tenant, workspace, context, authorized);
          return { refusal: refuseWith(`${refused.length === 1 ? "a message is" : `${refused.length} messages are`} no longer waiting for ${context} — read them again (GET …/sessions/${context}/messages?waiting=1); nothing was started`, 409, { refused }) };
        }
        // What fits in the turn's block goes in; the rest waits again and the
        // answer says so (`left`) — none is marked used that the agent did not
        // read (Codex, 19 Nov 2026).
        // Each in by a grant alone keeps that mark on the run, so a replay answers `trusted` as this start did (Codex).
        const all = taken.map((m) => (trustedIds?.has(m.id) ? { ...asRunMessage(m), trusted: true as const } : asRunMessage(m)));
        const fit = messagesBlock(all)?.given ?? 0;
        left = all.slice(fit).map((m) => m.id);
        if (left.length) await freeSessionMessages(tenant, token, { ids: left });
        if (!fit) return { refusal: refuseWith("messages: none of them fits in one turn — nothing was started", 413, { left }) };
        claim = { token, messages: all.slice(0, fit) };
      }
      // FOL-595: who pays — the person who asked (signed in, or their own
      // `foldrun login` key, as koder's cloud jobs are); any other key starts
      // unattributed work. Read here, where a run is made, never for a
      // replay. startedBy (above) is the label, the payer the id.
      const payer = await payerOf(tenant, actor);
      try {
        const run = await enqueueFlowRun(
          tenant,
          workspace,
          [{ agent, instruction: task, group: 1, optional: false }],
          `adhoc:${agent}`,
          undefined,
          [],
          startedBy,
          { test, ...(context ? { session: { context, reg: authorized, epoch } } : {}), ...(request ? { request } : {}), ...(id ? { id } : {}), ...(snapshot ? { snapshot } : {}), ...(context ? { conversation: { context: { ...runContext(context), ...(authorized ? { reg: regTag(authorized) } : {}) }, input: { text: task } } } : {}), ...(inputs ? { inputs } : {}), ...(customer ? { customer } : {}), ...(payer ? { payer } : {}), ...(claim ? { sessionMessages: { claim: claim.token, messages: claim.messages } } : {}) },
        );
        return { run, left, replayed: false };
      } catch (err) {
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
        // The session was ended or made again while this start waited: the queue undid the run.
        if (err instanceof SessionChanged) return { refusal: refuse(err.message, 409) };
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
        const reused = (runId: string, what: string): Admitted => ({
          refusal: refuseWith(`request ${req1} already started ${runId}, ${what} — give each start its own request id`, 409, { runId, code: "request_reused" }),
        });
        if (!requestRowsKept()) {
          // A single machine without the database: the run records answer.
          const existing = runOfRequest(tenant, workspace, req1);
          if (existing) {
            const what = identityMismatch({ flow: existing.flow, contextId: existing.context?.id ?? null, test: existing.test === true, customer: existing.customer ?? null }, who);
            return what ? reused(existing.id, what) : { run: existing, left: leftOf(existing, []), replayed: true };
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
    if ("refusal" in admitted) return admitted.refusal;
    const { run, left, replayed } = admitted;
    // A run found again by its request id: the session is still the one this caller was checked as owning (FOL-461).
    if (replayed && context) await assertRegStill(tenant, workspace, context, authorized);
    // What the answer says, the same whether the run was made now or found.
    const receipt = {
      ...(run.request ? { request: run.request } : {}),
      ...(replayed ? { replayed: true } : {}),
      ...(run.sessionMessages?.length ? { messages: run.sessionMessages.map((m) => m.id) } : {}),
      ...(left.length ? { left } : {}),
      // Those taken in by the trust they were named with: present whenever messages were given, so a client knows
      // this platform checks them (FOL-461).
      ...(run.sessionMessages?.length ? { trusted: run.sessionMessages.filter((m) => m.trusted === true).map((m) => m.id) } : {}),
    };
    if (wantsWait(req)) return waitAndRespond(req, tenant, workspace, run, receipt);
    return NextResponse.json({ ok: true, runId: run.id, test: run.test === true, ...(run.snapshot ? { snapshot: run.snapshot.id } : {}), ...(run.context ? { context: run.context.id } : {}), ...(run.inputs?.length ? { inputs: run.inputs.map((f) => f.path) } : {}), ...(run.customer ? { customer: run.customer } : {}), ...receipt });
  } catch (err) {
    if (err instanceof SessionMessagesUnavailable) return refuse(err.message, 503);
    // The folder went between the check and the pin: the run was undone.
    if (err instanceof SnapshotRefused) return refuse(err.message, 404);
    // An input deleted between the check and the hold: the run was undone.
    if (err instanceof MissingInput) return refuse(missingText("this workspace", err.path), 404);
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
