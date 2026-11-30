// What a run's own record tells a caller who may only read it.
//
// A run parked on `wait: event` prints its release URL into its trace
// (core runner.ts: "release it with POST /v1/events/<account>/<ws>/<run>?
// token=…&step=n"), and that URL needs no credential: whoever POSTs it
// releases the step, with a body of their choosing as the event. The
// record is read by every role, so a viewer — or a leaked viewer key — could
// read the line and then post "paid" to the world's payment gate. A viewer
// "changes nothing, starts nothing" (permissions.ts), and an editor, who may
// release the step through POST …/approve anyway, loses nothing by seeing it.
//
// So the line stays in the record, and the routes that hand a record to a
// caller take the URL out of it unless the caller may run things (run:start).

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
  if (!("payer" in run)) return run;
  const { payer: _payer, ...rest } = run as T & { payer?: unknown };
  return rest as T;
}

/** What else this caller may not read of a run (FOL-461), when the run is a
 *  turn of a session that is not theirs (server/session-owner.ts
 *  sessionTextHidden decides, once per request): the text of the session
 *  messages it carried, and the link that releases its `wait: event` gate —
 *  whoever posts that link speaks into the owner's turn (Codex review). */
export interface RunView {
  hideMessages?: boolean;
}

/** The session messages of a run, without what they said (FOL-461). */
function withoutMessageText<T extends object>(run: T): T {
  const r = run as { sessionMessages?: Array<Record<string, unknown>> };
  if (!Array.isArray(r.sessionMessages) || !r.sessionMessages.length) return run;
  return { ...run, sessionMessages: r.sessionMessages.map((m) => ({ ...m, text: "", redacted: true })) };
}

/** A session turn as someone other than its owner may see it: no message text, no release link, and no
 *  summary — its one line can quote what the session was sent (Codex review). */
export function withoutSessionSecrets<T extends object>(run: T): T {
  const shown = "summary" in run ? { ...withoutMessageText(run), summary: null } : withoutMessageText(run);
  const raw = JSON.stringify(shown);
  return raw.includes("release it with POST") ? (JSON.parse(raw.replace(EVENT_LINK, HIDDEN_OWNER)) as T) : shown;
}
const HIDDEN_OWNER = "release it with the link the session's owner sees on this run";

/** A run record's JSON text, as this caller may read it. */
export function runTextFor(raw: string, actor: Pick<Actor, "role">, view: RunView = {}): string {
  // The payer is a top-level field: parsed out, never matched as text (a
  // step's result may say anything).
  if (raw.includes('"payer"')) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && "payer" in parsed) raw = JSON.stringify(withoutPayer(parsed), null, raw.startsWith("{\n") ? 2 : undefined);
  }
  // Another person's session turn: as withoutSessionSecrets shows it, whatever the text holds.
  if (view.hideMessages) return JSON.stringify(withoutSessionSecrets(JSON.parse(raw) as object));
  return mayReleaseRuns(actor) || !raw.includes("release it with POST") ? raw : raw.replace(EVENT_LINK, HIDDEN);
}

/** A run record as an object, as this caller may read it. */
export function runFor<T extends object>(run: T, actor: Pick<Actor, "role">, view: RunView = {}): T {
  const shown = withoutPayer(view.hideMessages ? withoutSessionSecrets(run) : run);
  if (mayReleaseRuns(actor)) return shown;
  const raw = JSON.stringify(shown);
  return raw.includes("release it with POST") ? (JSON.parse(runTextFor(raw, actor)) as T) : shown;
}
