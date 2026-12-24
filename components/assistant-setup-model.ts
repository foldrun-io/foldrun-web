// The Finish setup card's logic, without React: what the assistant asked the
// person for, whether each value is in the vault (from its names-only
// listing), and when the real run may start.

/** A value to give: its secret's name, a label and the steps to get it. */
export interface SetupItem {
  name: string;
  label: string;
  how: string;
}

/** A secret as the names-only listing gives it. */
export interface SecretEntry {
  name: string;
  /** Absent: a plain value. */
  kind?: string;
  /** Sites it is limited to: a program is then given a placeholder. */
  sites?: string[];
  /** "workspace": the project's own; else the organization's. */
  scope?: string;
}

/** Set, not set, or saved in a way a program cannot read as a value (an
 *  API's headers, a file, limited to sites): that one is entered again. */
export type ValueState = "set" | "missing" | "wrong-type";

/** Items from a reply, a stored conversation or the tab. Only the three known
 *  fields are taken, so nothing else can ride along into storage. */
export function setupItems(raw: unknown): SetupItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is SetupItem => Boolean(x) && typeof x.name === "string" && typeof x.label === "string" && typeof x.how === "string")
    .map(({ name, label, how }) => ({ name, label, how }));
}

export function mergeSetup(have: SetupItem[], more: SetupItem[]): SetupItem[] {
  return [...have.filter((h) => !more.some((m) => m.name === h.name)), ...more];
}

export function valueState(name: string, secrets: SecretEntry[]): ValueState {
  const entry = secrets.find((s) => s.name === name);
  return !entry ? "missing" : entry.kind || entry.sites?.length ? "wrong-type" : "set";
}

/**
 * Save one value, never over something the person was not told of. The name
 * is the model's choice, and it may be another flow's sign-in. So the listing
 * is read again first: a name the card showed as not set and that exists by
 * now is refused, one of another type is asked about, and a name the project
 * does not have goes in as create-only, which the server decides.
 */
export async function saveItem<R extends { status: number }>(o: {
  name: string;
  /** What the card showed when the person pressed Save. */
  shown: ValueState;
  /** The listing now; null when it cannot be read. */
  list: () => Promise<SecretEntry[] | null>;
  confirm: (entry: SecretEntry) => Promise<boolean>;
  put: (createOnly: boolean) => Promise<R | null>;
}): Promise<"saved" | "exists" | "unread" | "cancelled" | R> {
  const now = await o.list();
  if (!now) return "unread";
  const entry = now.find((s) => s.name === o.name);
  if (entry && o.shown === "missing") return "exists";
  if (entry && valueState(o.name, now) === "wrong-type" && !(await o.confirm(entry))) return "cancelled";
  const refused = await o.put(entry?.scope !== "workspace");
  if (!refused) return "saved";
  if (refused.status !== 409) return refused;
  await o.list();
  return "exists";
}

/**
 * The steps, ready for Markdown. A model wrote them, beside a field for a
 * secret: every link that leaves the dashboard shows the host it goes to, so
 * a label cannot pass for another site.
 */
export function setupSteps(how: string): string {
  return how
    // Characters that reorder text could move the host out of its place.
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    // Markdown reads "1." as a list and "۱." as more of the same paragraph.
    .replace(/\n(?=[۰-۹٠-٩]+[.)])/g, "\n\n")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (whole, label: string, href: string) => {
      const here = "https://dashboard.invalid";
      try {
        const url = new URL(href, here);
        return url.origin === here ? whole : `[${label} (\u2066${url.hostname}\u2069)](${url.href.replace(/\)/g, "%29")})`;
      } catch {
        return label;
      }
    });
}

/** Why the real run cannot start yet, or null when it can. */
export function testBlocked(o: { flow: string | null; unsaved: boolean; states: ValueState[] | null }): "files" | "values" | "flow" | null {
  if (o.unsaved) return "files";
  if (!o.states || o.states.some((s) => s !== "set")) return "values";
  return o.flow ? null : "flow";
}
