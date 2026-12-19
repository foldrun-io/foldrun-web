// One decision, many runs.
//
// Every run action here already existed one run at a time, which is fine
// until the day something breaks for all of them at once. When the nightly
// prune deleted the runner image, every flow on the box failed within the
// hour, and putting them right meant opening seventy run pages and clicking
// the same button on each. The same is true of a stop: a bad deploy that
// starts forty runs is stopped forty times, by hand, while they spend.
//
// The filter is deliberately small and literal — statuses, a flow name, a
// time window, an explicit list of ids. No query language: this is a blunt
// instrument for a bad morning, and anything cleverer would need a parser
// and a page of documentation for a route whose whole point is to be
// reachable in a hurry.
//
//   POST { action: "stop",  status: ["running", "queued"] }
//   POST { action: "rerun", status: ["failed"], since: "2026-09-03T14:00:00Z" }
//   POST { action: "rerun", runIds: ["run-x", "run-y"], from: 2 }
//   POST { action: "delete", runIds: ["run-x", "run-y"] }
//   POST { action: "delete", until: "2026-08-01T00:00:00Z" }
//
// Delete is an admin's (project:manage, dry runs too), two ways:
//   · by ids alone — what DELETE …/runs/<id> does, run by run (eraseRun): a
//     run still going is stopped first, its record and archived outputs go,
//     the ledger line stays (FOL-75, 5 Nov 2026: the runs list's bar and
//     `foldrun runs rm <id>…` looped one DELETE per run);
//   · by a filter (until, since, status, flow) — the customer's own way to
//     erase run content sooner than the retention window (FOL-124): finished
//     runs only, each read again right before it goes. More than a call's
//     share is not refused: the call deletes its share and says how many
//     still match (`remaining`), and the caller asks again.
//
// Nothing is implicit: a request naming no filter at all is refused rather
// than treated as "everything".

import { callerOf, doorOf, rerunCheck, StartHooksBusy, StartRefused } from "@/server/start-hooks";
import { NextRequest, NextResponse } from "next/server";
import { admit, type Permit } from "@/platform/admission";
import { errorResponse, payerOf, starterOf, reportError, requirePermission, refuse, refuseWith } from "@/server/api";
import { mayStopRun, SHARED_STOP_REFUSED } from "@/server/shared-agent";
import { rerunFrom, stopRun } from "@/platform/queue";
import { PlanLimitRefused } from "@/platform/plan-limits";
import { captureBeforePrune } from "@/platform/tracked-customers";
import { deleteRun, listRunSummaries, readRun, runDisplayStatus } from "@/lib/store";
import { eraseRun } from "@/server/run-erase";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

/** The most runs one call will touch. A bulk action is a recovery tool, not
 *  a migration: past this, the answer is almost certainly a wrong filter,
 *  and finding that out after two hundred reruns have been billed is the
 *  expensive way to learn it. */
const MAX = 100;

interface BulkBody {
  action?: "stop" | "rerun" | "delete";
  status?: string[];
  flow?: string;
  /** ISO instant — only runs that started at or after it. */
  since?: string;
  /** ISO instant — only runs that started at or before it. */
  until?: string;
  runIds?: string[];
  /** rerun only: which step to start from, as the trace numbers them. */
  from?: number;
  /** Answer with what WOULD be touched, and touch nothing. */
  dryRun?: boolean;
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let permit: Permit | undefined;
  try {
    const { workspace } = await ctx.params;
    const body = (await jsonObject(req, { optional: true })) as BulkBody;
    // Each action takes its single route's permission: stop and rerun
    // run:start, delete project:manage (as DELETE …/runs/<id>) — erasing a
    // trail is an admin's, not whoever may start runs.
    // When this request was let in (plan limits slice 1b).
    const authorizedAt = Date.now();
    const { tenant, actor } = await requirePermission(req, body.action === "delete" ? "project:manage" : "run:start");

    if (body.action !== "stop" && body.action !== "rerun" && body.action !== "delete") {
      return refuse('expected { action: "stop" | "rerun" | "delete" }', 400);
    }
    if (body.action === "rerun" && ["budget", "caps", "allowedHosts"].some(key => Object.hasOwn(body, key))) {
      return refuse("bulk reruns inherit each run’s caps; to lower a cap, start a single rerun", 400);
    }
    if (body.action === "delete" && body.from !== undefined) return refuse("from is rerun's; a delete takes the whole run", 400);
    // One permit for the whole rerun, however many runs it restarts; a stop or a delete starts nothing.
    if (body.action === "rerun" && body.dryRun !== true) permit = await admit("run_start", tenant);
    if (body.from !== undefined && !(Number.isInteger(body.from) && body.from >= 1)) {
      return refuse("from is a step's number in the trace, a whole number from 1", 400);
    }
    const hasFilter =
      (body.runIds?.length ?? 0) > 0 || (body.status?.length ?? 0) > 0 || !!body.flow || !!body.since || !!body.until;
    if (!hasFilter) {
      return refuse("name what to act on: runIds, status, flow, since or until — a bulk action never defaults to everything", 400);
    }

    // An unparseable date must refuse, not disappear. A clause that silently
    // dropped out of the filter turned `since: "yesterday"` into "everything
    // in the workspace", which is the one thing this route promises never
    // to mean.
    for (const field of ["since", "until"] as const) {
      const raw = body[field];
      if (raw !== undefined && Number.isNaN(new Date(raw).getTime())) {
        return refuse(`${field} is not a date: ${JSON.stringify(raw)} — use an ISO instant`, 400);
      }
    }
    const matched = select(tenant, workspace, body);
    // A filter deletes finished runs in shares; ids alone go run by run below.
    const idsOnly = (body.runIds?.length ?? 0) > 0 && !(body.status?.length) && !body.flow && !body.since && !body.until;
    if (body.action === "delete" && !idsOnly) return await deleteMatched(tenant, workspace, matched, body.dryRun === true);
    if (matched.length > MAX) {
      return refuseWith(`${matched.length} runs match, which is more than the ${MAX} one call will touch — narrow the filter (a tighter since/until is usually what is meant)`, 422, { matched: matched.length });
    }
    if (body.dryRun) {
      return NextResponse.json({ ok: true, dryRun: true, matched: matched.map((r) => r.id) });
    }

    // Each run is its own outcome. One that cannot be stopped because it
    // finished a second ago must not abort the other thirty: a partial
    // result that says which is far more useful than an error that says
    // nothing was done.
    const done: { runId: string; ok: boolean; newRunId?: string; error?: string; code?: string; planLimit?: unknown }[] = [];
    // FOL-595: who asks for the re-runs pays for them (rerun/route.ts).
    const payer = body.action === "rerun" ? await payerOf(tenant, actor) : null;
    // In/Out S3: each re-run asks the run.before hooks of its own flow or agent; a refusal is that item's.
    const startCheck = rerunCheck(tenant, workspace, doorOf(req), callerOf(tenant, actor));
    for (const run of matched) {
      try {
        if (body.action === "stop") {
          // Another editor's shared-agent turn is not theirs to stop (FOL-550).
          if (!(await mayStopRun(tenant, workspace, run.id, actor))) {
            done.push({ runId: run.id, ok: false, error: SHARED_STOP_REFUSED });
            continue;
          }
          stopRun(tenant, workspace, run.id, { by: actor.name });
          done.push({ runId: run.id, ok: true });
        } else if (body.action === "delete") {
          // DELETE …/runs/<id>'s own erase: stopped first when still going.
          done.push((await eraseRun(tenant, workspace, run.id)) ? { runId: run.id, ok: true } : { runId: run.id, ok: false, error: "run not found" });
        } else {
          const fresh = await rerunFrom(tenant, workspace, run.id, { step: body.from ?? 1 }, starterOf(actor), { authorizedAt, ...(payer ? { payer } : {}), beforeCreate: startCheck });
          done.push({ runId: run.id, ok: true, newRunId: fresh.id });
        }
      } catch (err) {
        // The same scrub one run's error gets: a refusal's sentence, but a
        // TypeError or an fs fault (with its server path) is logged and
        // answered as "something went wrong on our side" (30 Oct 2026).
        // A plan limit (an end customer new past the plan's figure, plan
        // limits slice 1b) says which, per item, as one run's refusal does.
        const pl = err instanceof PlanLimitRefused ? { code: err.code, planLimit: err.planLimit } : err instanceof StartRefused || err instanceof StartHooksBusy ? { code: err.code } : {};
        done.push({ runId: run.id, ok: false, error: reportError(err).message, ...pl });
      }
    }
    return NextResponse.json({
      ok: true,
      action: body.action,
      matched: matched.length,
      succeeded: done.filter((d) => d.ok).length,
      failed: done.filter((d) => !d.ok).length,
      runs: done,
      // A plan's refusal is true only now (an upgrade, a forget, an add lifts
      // it): an answer with nothing started is never replayed (Codex s1b d5 #7).
    // Only when nothing was started: a retry of a mixed answer must replay
    // the runs it made, never make them twice (Codex s1b d6 #5).
    }, done.some((d) => d.code === "plan_limit" || d.code === "start_refused" || d.code === "start_hooks_busy") && !done.some((d) => d.ok) ? { headers: { "x-foldrun-no-replay": "1" } } : undefined);
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** Delete (FOL-124): the first MAX of the finished runs matched, each read
 *  again first — one that is live after all is skipped, never stopped. */
async function deleteMatched(tenant: string, workspace: string, matched: { id: string; status?: string }[], dryRun: boolean) {
  const finished = matched.filter((r) => r.status === undefined || r.status === "completed" || r.status === "failed");
  const share = finished.slice(0, MAX);
  const remaining = finished.length - share.length;
  if (dryRun) return NextResponse.json({ ok: true, dryRun: true, action: "delete", matched: share.map((r) => r.id), remaining });
  const done: { runId: string; ok: boolean; error?: string }[] = [];
  for (const r of share) {
    try {
      const run = readRun(tenant, workspace, r.id);
      if (!run) {
        done.push({ runId: r.id, ok: false, error: "run not found" });
        continue;
      }
      if (run.status !== "completed" && run.status !== "failed") {
        done.push({ runId: r.id, ok: false, error: `${run.status} — only a finished run is deleted here; stop it first` });
        continue;
      }
      // Its end customer recorded first (plan limits slice 1b).
      if (run.customer) await captureBeforePrune(null, [{ tenant, customer: run.customer, at: run.startedAt ?? new Date().toISOString() }]);
      deleteRun(tenant, workspace, r.id);
      done.push({ runId: r.id, ok: true });
    } catch (err) {
      done.push({ runId: r.id, ok: false, error: reportError(err).message });
    }
  }
  // A run this call could not delete still matches if its record is there:
  // it counts in `remaining`, so a caller paging on it does not stop early
  // (one that deletes nothing in a call stops — `foldrun runs rm --until`).
  // A record that cannot be read is counted as still there: it may be.
  const stillThere = (id: string) => {
    try {
      return Boolean(readRun(tenant, workspace, id));
    } catch {
      return true;
    }
  };
  const left = done.filter((d) => !d.ok && stillThere(d.runId)).length;
  return NextResponse.json({
    ok: true,
    action: "delete",
    matched: share.length,
    succeeded: done.filter((d) => d.ok).length,
    failed: done.filter((d) => !d.ok).length,
    remaining: remaining + left,
    runs: done,
  });
}

/** The runs a filter names, newest first. Every clause is an AND, and an
 *  absent clause constrains nothing. Read off the runs index, as the list
 *  route is (30 Oct 2026): listRuns JSON-parsed every record in the
 *  workspace on every call, dry runs included, and only id, flow, status and
 *  startedAt are needed here. */
function select(tenant: string, workspace: string, body: BulkBody): { id: string; status?: string }[] {
  const ids = body.runIds?.length ? new Set(body.runIds) : null;
  const statuses = body.status?.length ? new Set(body.status) : null;
  const since = body.since ? new Date(body.since).getTime() : null;
  const until = body.until ? new Date(body.until).getTime() : null;
  const found = listRunSummaries(tenant, workspace)
    .filter((r) => {
      if (ids && !ids.has(r.id)) return false;
      // "stopped" is the status the runs list shows a run a person stopped;
      // its record says "failed" (runDisplayStatus). Either name matches it,
      // so `--status stopped` finds it and `--status failed` still does.
      if (statuses && !statuses.has(r.status) && !statuses.has(runDisplayStatus(r))) return false;
      if (body.flow && r.flow !== body.flow) return false;
      const at = new Date(r.startedAt).getTime();
      if (since !== null && Number.isFinite(since) && at < since) return false;
      if (until !== null && Number.isFinite(until) && at > until) return false;
      return true;
    })
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  // A run named by id is never dropped silently: one the index cannot
  // summarise (a torn record) or does not hold is still tried, so the answer
  // says what went wrong with it. Only when the ids are the whole filter — a
  // status or date clause cannot be judged without the summary.
  if (ids && !statuses && !body.flow && since === null && until === null) {
    const have = new Set(found.map((r) => r.id));
    const picked: { id: string; status?: string }[] = [...found];
    for (const id of ids) if (!have.has(id)) picked.push({ id });
    return picked;
  }
  return found;
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
