// What a run's own record tells a caller who may only read it.
//
// A run parked on `wait: event` prints its release URL into its trace
// (core runner.ts: "release it with POST /v1/inbound/<id>?step=n"), and that URL needs no credential: whoever POSTs it
// releases the step, with a body of their choosing as the event. The
// record is read by every role, so a viewer — or a leaked viewer key — could
// read the line and then post "paid" to the world's payment gate. A viewer
// "changes nothing, starts nothing" (permissions.ts), and an editor, who may
// release the step through POST …/approve anyway, loses nothing by seeing it.
//
// So the line stays in the record, and the routes that hand a record to a
// caller take the URL out of it unless the caller may run things (run:start).

import { inboundId } from "@/lib/inbound";
import { can } from "@/platform/permissions";
import type { Actor } from "@/server/auth";

/** The release URL as the runner printed it, inside JSON text (no quote, backslash or space in a URL). */
const EVENT_LINK = /release it with POST [^\s"\\]+/g;
const HIDDEN = "release it with the link an editor sees on this run";

/** May this caller see the links that release a run's gates? */
export function mayReleaseRuns(actor: Pick<Actor, "role">): boolean {
  return can(actor.role, "run:start");
}

/**
 * A run record without its payer (FOL-595): the member who pays is a user
 * id, and every role reads a run, so a viewer would learn another member's
 * id. Kept on the record for the charges; no run route or page shows it.
 */
export function withoutPayer<T extends object>(run: T): T {
  if (!("payer" in run) && !("billingOrigin" in run)) return run;
  const { payer: _payer, billingOrigin, ...rest } = run as T & { payer?: unknown; billingOrigin?: unknown };
  return { ...rest, ...(billingOrigin ? { billedBeforeMove: true } : {}) } as T;
}

/** A run record's JSON text, as this caller may read it. */
export function runTextFor(raw: string, actor: Pick<Actor, "role">): string {
  // The payer is a top-level field: parsed out, never matched as text (a
  // step's result may say anything).
  if (raw.includes('"payer"') || raw.includes('"billingOrigin"')) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && ("payer" in parsed || "billingOrigin" in parsed)) raw = JSON.stringify(withoutPayer(parsed), null, raw.startsWith("{\n") ? 2 : undefined);
  }
  if (!raw.includes("release it with POST")) return raw;
  if (!mayReleaseRuns(actor)) return raw.replace(EVENT_LINK, HIDDEN);
  return raw.replace(/(release it with POST (?:https?:\/\/[^/\s"\\]+)?)\/v1\/events\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\?token=([a-f0-9]{32})(?:&step=(\d+))?/g,
    (_, prefix, tenant, workspace, run, token, step) =>
      prefix + "/v1/inbound/" + inboundId("event", tenant, workspace, run, token) + (step ? "?step=" + step : ""));
}

/** A run record as an object, as this caller may read it. */
export function runFor<T extends object>(run: T, actor: Pick<Actor, "role">): T {
  const shown = withoutPayer(run);
  const raw = JSON.stringify(shown);
  if (!raw.includes("release it with POST")) return shown;
  const text = runTextFor(raw, actor);
  return text === raw ? shown : JSON.parse(text) as T;
}
