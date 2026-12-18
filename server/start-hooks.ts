// The start check (In/Out S3): before any NEW run is made at a door, the
// account's, the project's and the target's run.before hooks (`on: run.before`) are
// asked whether it may happen. Each door calls checkStart at the branch that
// has decided to make a run — after its own checks (who, which flow or
// agent) and after a replay of an accepted start was answered, so a retry
// never asks twice. A refusal throws StartRefused (403, code start_refused,
// never kept for an Idempotency-Key's replay: the policy may change); too
// many hooks running at once throws StartHooksBusy (503, retry). No start
// hook named: nothing runs, nothing waits.

import type { StartCaller, StartDoor } from "@/lib/start-hooks";
import { startVerdict, type StartCheck } from "@/platform/start-check";
import { ApiError, cliLoginPerson } from "@/server/api";
import { listApiKeys } from "@/server/auth";
import { audit } from "@/server/audit";
import { isMcpInnerCall } from "@/server/mcp-inner";
import { isSocketCall } from "@/server/door-mark";
import type { Actor } from "@/server/auth";
import type { RerunStart } from "@/platform/queue";
import { agentHooks } from "@/lib/start-hooks";

export class StartRefused extends ApiError {
  code = "start_refused";
  hook: string;
  constructor(hook: string, reason: string) {
    super(`refused by the run.before hook ${hook}: ${reason} — nothing was started`, 403);
    this.hook = hook;
  }
}

export class StartHooksBusy extends ApiError {
  code = "start_hooks_busy";
  retryAfter = 1;
  constructor() {
    super("too many run.before hooks are running at once — nothing was started; try again in a second", 503);
  }
}

/** Which REST-shaped door a request came through: an MCP tool's in-process
 *  call, the run socket's loopback call, or the REST API itself. */
export function doorOf(req: { headers: Headers }): Extract<StartDoor, "rest" | "mcp" | "socket"> {
  if (isMcpInnerCall(req.headers)) return "mcp";
  if (isSocketCall(req.headers)) return "socket";
  return "rest";
}

/** Who is starting it, from the caller the route authenticated — as a
 *  function, so it is looked up only when a run.before hook will run. A person's
 *  own `foldrun login` key is that person, verified as a member now (the
 *  same id and email as their browser); any other key is itself, by its own
 *  label, never its maker's address. */
export function callerOf(tenant: string, actor: Actor): () => Promise<StartCaller> {
  // Read once per start: the hook and the audit line name the same caller (Codex S3 r3).
  let once: Promise<StartCaller> | undefined;
  return () => (once ??= read());
  async function read(): Promise<StartCaller> {
    if (actor.kind === "user") return { kind: "person", id: actor.id, email: actor.name };
    if (actor.oauthApp || actor.mcp) return { kind: "app", id: actor.id, label: (actor.oauthApp ?? actor.mcp)!.client };
    // A lookup that fails throws (startVerdict answers busy, try again): never a different caller in its place (Codex S3 r2).
    const person = await cliLoginPerson(tenant, actor);
    if (person) return { kind: "person", id: person.id, email: person.name };
    const key = (await listApiKeys(tenant)).find((k) => k.id === actor.id);
    return { kind: "api-key", id: actor.id, ...(key?.label ? { label: key.label } : {}) };
  }
}

export type { StartCheck };

export interface InboundStart {
  caller: StartCheck["caller"];
  startedBy: string | null;
  payer: string | null;
}

/** Ask the run.before hooks; return when every one allowed it (or none is named). */
export async function checkStart(c: StartCheck): Promise<void> {
  const v = await startVerdict(c);
  if (v.allow) return;
  if (v.busy) throw new StartHooksBusy();
  const who = typeof c.caller === "function" ? await c.caller().catch(() => null) : c.caller;
  await audit("run.start_refused", {
    actor: who ? (who.email ?? (who.id ? `${who.kind}:${who.id}` : who.kind)) : "unknown",
    tenant: c.tenant,
    subject: `${c.workspace}/${c.target.kind}:${c.target.name}`,
    detail: { door: c.door, workspace: c.workspace, hook: v.hook, reason: v.reason.slice(0, 300), ...(v.failed ? { failed: true } : {}) },
  });
  // A hook's own refusal is said as it wrote it. A failure (a file that does not parse, a path, a parser's quote) is
  // the team's to read: said in full to a team credential (rest, mcp, socket), and only that it failed to a door that
  // opens one flow (webhook, email, A2A); the audit line keeps the whole of it (Codex S3 r4).
  const team = c.door === "rest" || c.door === "mcp" || c.door === "socket";
  throw new StartRefused(v.hook, v.failed && !team ? "the run.before hooks could not be checked, so nothing was started — the organization can see why in its audit log" : v.reason);
}

/** A re-run's start check, as rerunFrom's beforeCreate: the target the source
 *  run names (a flow, or `adhoc:<agent>`), the edited instruction as its task. */
export function rerunCheck(tenant: string, workspace: string, door: StartDoor, caller: StartCheck["caller"]): (start: RerunStart) => Promise<void> {
  return (start) =>
    checkStart({
      tenant,
      workspace,
      door,
      target: start.target,
      targetHooks: start.target.kind === "agent" ? agentHooks(tenant, workspace, start.target.name) : start.flowHooks,
      caller,
      task: start.task,
      inputs: start.inputs,
      test: start.test,
      customer: start.customer,
      rerunOf: start.rerunOf,
      from: start.from,
    });
}
