// A request's JSON body, read as the object every write route expects.
//
// `await req.json()` answers whatever the bytes say: `null`, `[]`, `"x"` or
// `7` are all valid JSON, and a route that then read `body.name` threw a
// TypeError — a 500 "something went wrong on our side" for what is the
// caller's mistake (30 Oct 2026). Routes that read a body go through here
// instead: anything but a JSON object is a 400 that says what was expected,
// before a field is touched. Each route still checks its own fields' types.

import { ApiError } from "./api.ts";
import { markOldProjectNames } from "./api-version.ts";
import { legacyAliasOpen, legacySunset } from "./legacy-routes.ts";
import { foreignRequestPath, projectQueryParam, projectQueryRefusal, projectRequestNames, type OldNames } from "./project-request-names.ts";

export type JsonObject = Record<string, unknown>;

/**
 * The body as a JSON object, or ApiError 400.
 *
 * `optional` is for the routes whose every field is optional (a PATCH that
 * changes what it is given): an empty body reads as `{}` there, as the
 * `.catch(() => ({}))` they used to carry made it. Malformed JSON is never
 * read as empty — it is refused with the same "malformed JSON" errorStatus
 * gives a SyntaxError.
 */
export async function jsonObject(req: Request, opts: { optional?: boolean; maxBytes?: number; capture?: (bytes: Uint8Array) => void } = {}): Promise<JsonObject> {
  const bytes = opts.maxBytes === undefined ? new Uint8Array(await bodyBytes(req)) : await boundedBytes(req, opts.maxBytes);
  opts.capture?.(bytes);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: opts.maxBytes !== undefined }).decode(bytes); }
  catch { throw new ApiError("Send the JSON body as UTF-8.", 400); }
  if (!text.trim()) {
    if (opts.optional) return {};
    throw new ApiError("expected a JSON object body", 400);
  }
  return ownNames(req, parseJsonObject(text));
}

/** An empty request has no object. Any supplied bytes must form an object. */
export async function optionalJsonObject(req: Request): Promise<JsonObject | undefined> {
  const bytes = await bodyBytes(req);
  return bytes.byteLength === 0 ? undefined : ownNames(req, parseJsonObject(new TextDecoder().decode(bytes)));
}

/** How this request treats the old project names: read (and collected for
 *  the Deprecation and Sunset headers) until api.legacy_sunset has passed,
 *  then refused, on every pin (server/project-request-names.ts). */
function oldNames(): OldNames {
  const sunset = legacySunset();
  return { refusedSince: legacyAliasOpen(undefined, sunset) ? null : sunset, seen: [] };
}

/** A /v1 body's `project`/`projects` read as the names routes read
 *  (server/project-request-names.ts). An old name is read until the sunset,
 *  and its answer says it is deprecated; past the sunset it is a 400 naming
 *  the new one. Other doors' bodies are left alone. */
export function ownNames<T>(req: Request, body: T): T {
  let path: string;
  try { path = new URL(req.url).pathname; } catch { return body; }
  if (!path.startsWith("/v1/") || foreignRequestPath(path)) return body;
  const old = oldNames();
  const refusal = projectRequestNames(req.method.toUpperCase(), path, body, old);
  if (refusal) throw new ApiError(refusal, 400);
  if (old.seen?.length) markOldProjectNames(req);
  return body;
}

/** The project a /v1 route's query string names (`?project=`), or null. The
 *  older `?workspace=` is read until the sunset, its answer marked
 *  deprecated; past the sunset it is a 400 naming `project`. */
export function projectQuery(req: Request): string | null {
  let params: URLSearchParams;
  try { params = new URL(req.url).searchParams; } catch { return null; }
  const old = oldNames();
  const refusal = projectQueryRefusal(params, old);
  if (refusal) throw new ApiError(refusal, 400);
  if (old.seen?.length) markOldProjectNames(req);
  return projectQueryParam(params);
}

async function boundedBytes(req: Request, max: number): Promise<Uint8Array> {
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes = new Uint8Array(max);
  let used = 0;
  for (;;) {
    const { value, done } = await reader.read().catch(() => { throw new ApiError("could not read the request body", 400); });
    if (done) return bytes.subarray(0, used);
    if (used + value.length > max) {
      void reader.cancel().catch(() => {});
      throw new ApiError(`Send a JSON body of at most ${max} bytes.`, 413);
    }
    bytes.set(value, used);
    used += value.length;
  }
}

async function bodyBytes(req: Request): Promise<ArrayBuffer> {
  try {
    return await req.arrayBuffer();
  } catch {
    throw new ApiError("could not read the request body", 400);
  }
}

function parseJsonObject(text: string): JsonObject {
  // A NUL (\u0000) in any string or key: Postgres cannot hold one in text or
  // jsonb ("unsupported Unicode escape sequence"), so a hosted write of it was
  // a 500 (FOL-199, hosted fuzz: POST /v1/mcp/clients with a name holding
  // one). No field here means anything by it — refused before any is read.
  const NUL = Symbol("nul");
  let value: unknown;
  try {
    value = JSON.parse(text, (k, v) => {
      if (k.includes("\u0000") || (typeof v === "string" && v.includes("\u0000"))) throw NUL;
      return v;
    });
  } catch (err) {
    if (err === NUL) throw new ApiError("text in the body cannot hold a NUL character (\\u0000)", 400);
    throw new ApiError("malformed JSON", 400);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError("expected a JSON object body", 400);
  }
  return value as JsonObject;
}

/** A field that must be a string when present: its value, undefined when
 *  absent, ApiError 400 naming the field otherwise. */
export function optionalString(body: JsonObject, field: string): string | undefined {
  const v = body[field];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ApiError(`${field} must be a string`, 400);
  return v;
}
