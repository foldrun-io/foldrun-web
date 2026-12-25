// Run one hook once, on a sample event, and report its answer.
//
// The segment is named [flow] because Next.js allows one dynamic segment name
// per level, and hooks/[flow]/ already holds a flow's WEBHOOK (GET its URL,
// POST rotate). Here the param is a HOOK's name — hooks/<name>/hook.md in the
// workspace, else library/hooks/<name>/ — the same nearest-wins rule a run
// resolves with, so what is tested is what a step would run.
//
// A hook is customer code. On an install that isolates runs it only ever
// runs inside a step's sandbox, so this refuses there (server/hooks.ts,
// hookTestRefusal) rather than spawn it in the web process; it spawns only on
// a laptop, where every step already runs in-process.
//
// A webhook.before hook (on: webhook.before) is the exception: it never runs as a
// process anywhere — core door.ts runs it in a WebAssembly engine on a
// throwaway thread, as the webhook route does — so it is tested here on
// every install. The event is a request ({method, url, headers, body}) and
// `secrets` are the values the tester typed: never the vault's, which a
// hook could otherwise print back to whoever may press Test.

import { versionedJson } from "@/server/api-version";
import { runStartHooks, runRunHooks, startTask, type RunAfterInput, type StartInput } from "@/lib/start-hooks";
import { isPlatformEvent, runPlatformHooks } from "@/lib/platform-hooks";
import { NextRequest } from "next/server";
import { requirePermission, errorResponse, ApiError } from "@/server/api";
import { idempotent } from "@/server/idempotency";
import { workspaceDir } from "@/lib/store";
import { libraryDir } from "@/lib/library";
import { resolveHooks, runHook, isHookName } from "@/lib/hooks";
import { brandWordsOf } from "@/server/locale";
import { brandForHost } from "@/server/locale-host";
import { hookTestRefusal, testEvent } from "@/server/hooks";
import { inProcessClaimRefusal } from "@/platform/in-process-trust.ts";
import { runDoorHook, doorRequest } from "@/lib/door";
import { jsonObject } from "@/server/body";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string; flow: string }> }) {
  try {
    const tenant = (await requirePermission(req, "run:start")).tenant;
    const { workspace, flow: name } = await ctx.params;
    const body = (await jsonObject(req, { optional: true })) as { event?: unknown };
    if (body.event !== undefined && (!body.event || typeof body.event !== "object" || Array.isArray(body.event))) {
      throw new ApiError("event is one JSON object — the event the hook reads on stdin", 400);
    }

    // A hook's folder name, never a path (30 Oct 2026; core resolveHooks
    // refuses it too): a 400 before anything on disk is looked at.
    if (!isHookName(name)) throw new ApiError(`invalid hook "${name}" — lowercase letters, digits and dashes`, 400);
    const root = workspaceDir(tenant, workspace);
    const r = resolveHooks({ workspaceRoot: root, libraryRoot: libraryDir(tenant), names: [name] });
    if (r.missing.length) throw new ApiError(`no hook "${name}" in this project's hooks/ or the organization library`, 404);
    if (r.errors.length) throw new ApiError(r.errors[0], 422);
    const def = r.hooks[0];

    if (def.on === "webhook.before") {
      const event = testEvent(def, workspace, body.event as Record<string, unknown> | undefined);
      const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((event.headers ?? {}) as Record<string, unknown>)) if (typeof v === "string") headers[k.toLowerCase()] = v;
      const secrets: Record<string, string> = {};
      for (const [k, v] of Object.entries((event.secrets ?? {}) as Record<string, unknown>)) if (typeof v === "string") secrets[k] = v;
      let url: string;
      try {
        url = new URL(str(event.url, "https://example.com/v1/inbound/webhook_example")).toString();
      } catch {
        throw new ApiError("url is a whole URL, like https://example.com/v1/inbound/webhook_example", 400);
      }
      const request = doorRequest({ method: str(event.method, "POST").toUpperCase(), url, headers, body: Buffer.from(str(event.body, "")) }, secrets);
      // The account's share of the engine, as at the door: a Test is no way
      // around the cap on threads.
      const answer = await runDoorHook(def, request, { key: tenant });
      if (answer.busy) return versionedJson(req, { error: "busy — too many webhook.before hooks running; try again" }, { status: 503, headers: { "retry-after": "2" } });
      return versionedJson(req, { ...answer, hook: def.name, on: def.on, scope: def.scope, event });
    }

    if (def.on === "run.before") {
      // A run.before hook runs in the sandboxed engine at the door (In/Out S3), as a
      // webhook.before hook does: testable here, within the account's share.
      const event = testEvent(def, workspace, body.event as Record<string, unknown> | undefined);
      const { event: _e, hook: _h, run_id: _r, step: _s, agent: _a, workspace: _w, ...given } = event;
      // The task cut and flagged exactly as at a real door, so a hook that reads taskTruncated answers here as it will there.
      const cut = startTask(typeof given.task === "string" ? given.task : "");
      given.task = cut.task;
      given.taskTruncated = cut.taskTruncated;
      const answer = await runStartHooks([def], given as unknown as StartInput, { key: tenant });
      if (answer.busy) return versionedJson(req, { error: "busy — too many hooks running; try again" }, { status: 503, headers: { "retry-after": "2" } });
      return versionedJson(req, { ...answer, hook: def.name, on: def.on, scope: def.scope, event: given });
    }

    if (def.on === "run.after" || def.on === "failure.before") {
      // The runner's own hooks run in the same sandboxed engine as run.before
      // hooks (core start-hooks.ts runRunHooks): testable here, within the
      // account's share, on a sample of what happened.
      const event = testEvent(def, workspace, body.event as Record<string, unknown> | undefined);
      const { event: _e, hook: _h, run_id: _r, step: _s, agent: _a, workspace: _w, ...given } = event;
      // run_id and agent are what happened here, not the base every agent's event carries.
      const input = { ...given, run_id: typeof _r === "string" ? _r : "run-test", ...(def.on === "failure.before" && typeof _a === "string" ? { agent: _a } : {}) };
      const [result] = await runRunHooks([def], input as unknown as RunAfterInput, { key: tenant });
      if (result?.did === "error" && result.text === "not asked: too many hooks running at once") return versionedJson(req, { error: "busy — too many hooks running; try again" }, { status: 503, headers: { "retry-after": "2" } });
      return versionedJson(req, {
        ok: result?.did !== "error",
        ...(result?.did === "refuse" ? { decision: "deny", reason: result.text } : {}),
        ...(result?.did === "note" ? { note: result.text } : {}),
        ...(result?.did === "error" ? { failure: result.text } : {}),
        ms: result?.ms ?? 0,
        hook: def.name, on: def.on, scope: def.scope, event: input,
      });
    }

    if (isPlatformEvent(def.on)) {
      // The platform's own hooks (approval.*, secret.before, network.before,
      // notify.before, deploy.*) run in the same sandboxed engine (core
      // platform-hooks.ts): testable here, within the account's share, on a
      // sample of what happened. Nothing is decided, sent or deployed.
      const event = testEvent(def, workspace, body.event as Record<string, unknown> | undefined);
      const { event: _e, hook: _h, run_id: _r, step: _s, agent: _a, workspace: _w, ...given } = event;
      const input = { ...given, ...(typeof _r === "string" ? { run_id: _r } : {}), ...(typeof _a === "string" ? { agent: _a } : {}) };
      const v = await runPlatformHooks([def], def.on, input, { key: tenant, failClosed: true });
      const result = v.results[0];
      if (result?.did === "error" && /too many hooks/.test(result.text ?? "")) return versionedJson(req, { error: "busy — too many hooks running; try again" }, { status: 503, headers: { "retry-after": "2" } });
      return versionedJson(req, {
        ok: result?.did !== "error",
        ...(result?.did === "refuse" ? { decision: "deny", reason: result.text } : {}),
        ...(result?.did === "note" || result?.did === "rewrite" ? { note: result.text } : {}),
        ...(v.body ? { body: v.body } : {}),
        ...(result?.did === "error" ? { failure: result.text } : {}),
        ms: result?.ms ?? 0,
        hook: def.name, on: def.on, scope: def.scope, event: input,
      });
    }

    const refusal = hookTestRefusal(process.env, brandWordsOf(brandForHost(req.headers.get("host"))).cli);
    // `failure` too, so a caller that prints an answer (the CLI) says why.
    if (refusal) return versionedJson(req, { ...refusal, hook: def.name, on: def.on, scope: def.scope, failure: refusal.summary });
    // In-process, the hook runs here, beside the platform's own files: only
    // while the trust rule allows code in this process (platform
    // in-process-trust.ts; Codex r2).
    const untrusted = await inProcessClaimRefusal();
    if (untrusted) throw new ApiError(untrusted, 409);

    const event = testEvent(def, workspace, body.event as Record<string, unknown> | undefined);
    // runHook strips the environment to PATH/HOME/locale before the child
    // sees it — no platform secret, no model key — and kills it at its timeout.
    const answer = await runHook(def, event, { cwd: root, env: process.env });
    // The hook's own answer at the top level (ok, decision, reason, input,
    // context, reply, note, failure, ms), with which hook and what it read.
    return versionedJson(req, { ...answer, hook: def.name, on: def.on, scope: def.scope, event });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  // `event` carries the secrets the tester typed (event.secrets): answered once, not kept 24 h.
  return idempotent(args[0], () => postOnce(...args), { secretFields: ["event"] });
}
