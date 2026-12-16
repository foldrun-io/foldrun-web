// Files to text, as the three routes answer it (12 Nov 2026):
//
//   POST /v1/extract                                 a file sent whole
//   GET  /v1/extract/<id>                            a job, polled
//   POST /v1/workspaces/<ws>/storage/extract         a stored file, its text written beside it
//
// The work is the platform's (platform extract.ts): the parser pod, Whisper,
// artifacts, jobs, limits. A route waits up to `wait` seconds (0–60, default
// 50) for the job: done is 200 with the text, still running is 202 with where
// to poll, failed is the job's own refusal with its status and code.

import { NextResponse } from "next/server";
import { ApiError, errorResponse, payerOf } from "./api.ts";
import { creditFailure } from "@/platform/entitlement.ts";
import { scopeAllows } from "@/platform/scope.ts";
import { ExtractError, extractPriced, type ExtractCharge, type ExtractJob } from "@/platform/extract.ts";
import { listApiKeys, type Actor } from "./auth.ts";
import { modelGrantOf } from "@/platform/api-keys-db.ts";
import { toolPayerOfKey } from "@/platform/gateway-door.ts";

export const DEFAULT_WAIT_S = 50;
export const MAX_WAIT_S = 60;

/** `wait`, as seconds: a number 0–60, default 50; anything else is a 400. */
export function waitSeconds(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_WAIT_S;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > MAX_WAIT_S) throw new ApiError(`wait is seconds, 0 to ${MAX_WAIT_S}`, 400);
  return n;
}

/** The credential a job is started by: the rate limit's key, and who may read it. */
export const credentialOf = (actor: Actor) => `${actor.kind}:${actor.id}`;

/** Who pays for an extraction this caller starts (FOL-569): the account, from credits, as
 *  one job per credential (`api:<kind>:<id>`, its line on the ledger), the person behind it named where known. A
 *  key that carries a model grant pays as its tool calls at the gateway do — its own job and limits (Codex
 *  review: a key held to the plan, or to a budget, is held to it here too). */
export async function chargeFor(tenant: string, actor: Actor): Promise<ExtractCharge> {
  const payer = await payerOf(tenant, actor);
  // Local no-auth's synthetic key (server/auth.ts, `next dev` only) has no record: the account pays.
  const devKey = process.env.FOLDRUN_DEV_NO_AUTH === "1" && actor.kind === "key" && actor.id === "dev";
  if (actor.kind === "key" && !devKey) {
    const key = (await listApiKeys(tenant)).find((k) => k.id === actor.id);
    // Gone since it was checked (revoked mid-upload): where extraction is charged, refused — never charged
    // without its limits (Codex review); where it is not, nothing is charged to anyone.
    if (!key) {
      if (extractPriced()) throw new ApiError("this key was revoked", 401);
      // Decided now: free, even if prices are set before the work is admitted (Codex review).
      return { free: "the key was revoked while extraction was not charged" };
    }
    const grant = modelGrantOf(key);
    if (grant) return { who: await toolPayerOfKey({ tenant, keyId: actor.id, grant, ...(key.requireCustomer ? { requireCustomer: true } : {}), ...(payer ? { payer } : {}) }) };
  }
  return { who: { tenant, kind: "coding", job: `api:${credentialOf(actor)}`, ...(payer ? { payer } : {}) } };
}

/** May this caller read this job? Any member of the account, except that a
 *  member or key held to some workspaces reads only jobs of those — and the
 *  account-level jobs it started itself. */
export function mayRead(actor: Actor, job: ExtractJob): boolean {
  if (actor.workspaces === null) return true;
  if (job.workspace) return scopeAllows(actor.workspaces, job.workspace);
  return job.actor === credentialOf(actor);
}

/** A job's public view (GET /v1/extract/<id>). */
export function jobView(job: ExtractJob) {
  return {
    id: job.id,
    status: job.status,
    ...(job.workspace ? { workspace: job.workspace } : {}),
    ...(job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
    ...(job.writePath ? { wrote: job.wrote } : {}),
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

/** What a POST answers once it has waited: the text, the job to poll, or the refusal. */
export async function answerFor(job: ExtractJob | null, extra: (job: ExtractJob) => Record<string, unknown> = () => ({})) {
  if (!job) return errorResponse(new ApiError("the extraction was lost — ask again", 500));
  if (job.status === "running") {
    // Retry-After: when polling is worth it again.
    return NextResponse.json({ id: job.id, status: "running", poll: `/v1/extract/${job.id}` }, { status: 202, headers: { "retry-after": "3" } });
  }
  if (job.status === "failed" || !job.result) {
    const e = job.error ?? { status: 500, code: "internal", message: "the extraction failed on our side" };
    const err = new ExtractError(e.status, e.code, e.message, e.status === 429 || e.status === 503 ? 15 : undefined);
    if (e.status === 402) return creditFailure(job.tenant, err, "extract");
    return errorResponse(err);
  }
  return NextResponse.json({ ...job.result, ...extra(job) });
}
