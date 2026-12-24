import { costEstimatedOf } from "@/server/cost-estimated";
import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { requireCaller, errorResponse, ApiError } from "@/server/api";
import { runFor } from "@/server/run-links";
import { requireWorkspace } from "@/lib/storage";
import { parseRunFilter, matchesRunFilter, isEmptyFilter } from "@/lib/runs-filter";
import { listRunSummariesAsync, readRun, runCost, runTokens, runDisplayStatus, runVerdict, runFailure, runFromSummary } from "@/lib/store";
import { outcomeOf } from "@/lib/outcome";
import { intParam } from "@/server/query";
import { runCharges, runSettled } from "@/server/run-charges";
import { filesRunOfRequest, requestRow, requestRowsKept } from "@/platform/run-requests";
import { byPosition, cursorOf, isAfter, parseBefore } from "@/server/runs-cursor";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string }> },
) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    // A name with no workspace is a 404 as on its siblings (vocabulary, runtimes,
    // proposals, storage), not an empty list that reads as "nothing here".
    requireWorkspace(tenant, workspace);
    // 1..500, 50 unasked: `abc` used to return nothing and `-5` the oldest five.
    const limit = intParam(req.nextUrl.searchParams.get("limit"), 50, 1, 500);
    // FOL-72 step 9: tool, tool_error, agent, model, min_tokens, min_secs —
    // read off the index too. The limit counts runs that match.
    const { filter, problems } = parseRunFilter(req.nextUrl.searchParams);
    if (problems.length) throw new ApiError(problems.join("; "), 400);
    // The index, not the records: a list never parses every run.
    // Newest first, a tie broken by id, so a page boundary has one place.
    const all = (await listRunSummariesAsync(tenant, workspace)).sort(byPosition);
    // FOL-482: with the database, a request id is answered by its request
    // row, not by the summaries (an older worker may rewrite one without it).
    let requestRun: string | null | undefined;
    if (filter.request && requestRowsKept()) {
      const row = await requestRow(tenant, workspace, filter.request);
      // A row whose made mark was lost still names a run that is there.
      requestRun = row && (row.made || readRun(tenant, workspace, row.runId)) ? row.runId : (row ? null : (filesRunOfRequest(tenant, workspace, filter.request)?.id ?? null));
      delete filter.request;
    }
    // Paging (5 Nov 2026): `before` is the `next` of the page before — or a
    // time, or a run id — and the page is the matches older than it. Absent,
    // the newest page, as before.
    const before = parseBefore(req.nextUrl.searchParams.get("before"), all);
    const matching = (isEmptyFilter(filter) ? all : all.filter((r) => matchesRunFilter(r, filter))).filter((r) => requestRun === undefined || r.id === requestRun).filter(
      (r) => before === null || isAfter(r, before),
    );
    const runs = matching.slice(0, limit);
    // The cursor for the page after this one; null when this is the last.
    const next = matching.length > runs.length ? cursorOf(runs[runs.length - 1]) : null;
    const charges = await runCharges(tenant);
    // List view stays light: step results/events are on GET /runs/<id>.
    // Redacted for the caller as one run is (FOL-657, Codex): a failure's
    // explanation, kept whole in the index, may quote a release link.
    return versionedJson(req, publicBody(req, runFor({
      runs: runs.map((r) => ({
        id: r.id,
        flow: r.flow,
        status: r.status,
        // One line, and the reason the list is worth reading: a status says
        // a run finished, this says what it found. Cheap enough for the
        // light projection — it is a sentence, not a step result.
        summary: r.summary ?? null,
        // Which step failed and why — what a search for an error's words
        // matches on the runs page, now for the CLI too (Codex review).
        failure: runFailure(runFromSummary(r)),
        // FOL-54: the run in the words every surface uses — the verdict its
        // summary leads with, and the one outcome (core outcome.ts), so a
        // caller never re-parses a summary or re-derives what a page shows.
        verdict: runVerdict(r),
        outcome: outcomeOf(runDisplayStatus(r), runVerdict(r)),
        startedAt: r.startedAt,
        finishedAt: r.finishedAt ?? null,
        // The conversation it is a turn of (FOL-162), when it is one.
        ...(r.context ? { context: r.context } : {}),
        // The end customer it is for (FOL-168), when one was named.
        ...(r.customer ? { customer: r.customer } : {}),
        // The hosts it is held to (FOL-695), when a list was given.
        ...(r.allowedHosts ? { allowedHosts: r.allowedHosts } : {}),
        // The request id it was started under (FOL-482), so a client looking a lost start up by
        // ?request= can check the row is its own and not trust a lone row from a platform that ignored it.
        ...(r.request ? { request: r.request } : {}),
        // The run's own total, so "what does this desk cost" is one read
        // rather than a sum the caller has to remember to do. The steps keep
        // their own figures for the breakdown.
        // The same figure as the run's own answer and its wait verdict (core runCost).
        costUsd: runCost(r),
        ...costEstimatedOf(r),
        // FOL-54: what the account was charged for it — the ledger's line, in
        // USD (one credit is one cent); null until the ledger settles it.
        // costUsd above is the token cost at the model's list price, not the bill.
        chargedUsd: runSettled(r, charges) ? charges.usd.get(r.id) ?? null : null,
        // FOL-635: the part of chargedUsd a plan's credit paid; null until it settles.
        coveredUsd: runSettled(r, charges) ? charges.covered.get(r.id) ?? 0 : null,
        // Token counts, cache reads and writes beside fresh input, so a
        // runs table can show how much of a desk's context the cache served.
        tokens: runTokens(r),
        steps: r.steps.map((s) => ({ agent: s.agent, status: s.status, costUsd: s.costUsd, ...(s.costEstimated ? { costEstimated: true } : {}), tokens: s.tokens ?? null })),
      })),
      next,
    }, actor)));
  } catch (err) {
    return errorResponse(err);
  }
}
