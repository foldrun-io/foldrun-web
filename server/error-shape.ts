// One API, Anthropic's shape (owner, 22 Nov 2026: "one api works with both
// platform and the llm proxy like how anthropic does itself"). From API
// version 2026-11-22 an /v1 refusal is the body /v1 already answers with:
//
//   { "type": "error", "error": { "type": "not_found_error", "message": "…" } }
//
// Before it, and for the dashboard (a signed-in browser: it ships with the
// server and still reads `{ error: "…" }`), the old body. The proxy decides
// which, per request (api-limits.ts apiGate, ERROR_SHAPE_HEADER), and the one
// place every refusal is built (api.ts errorResponse) reads that here.

import { AsyncLocalStorage } from "node:async_hooks";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external.js";
import { RESOLVED_VERSION_HEADER, ERROR_SHAPE_HEADER, type ErrorShape } from "./api-version.ts";
import { actionFirst, brandedError, foldrunError } from "@/platform/error-catalog";
import { sayInBrand } from "@/platform/brand-words";
import { brandForHost, type Brand } from "./locale-host.ts";
import { currentRequestId } from "./access-log.ts";

/** A shape set for code that runs outside a request Next started — a test,
 *  or a handler called by another handler. */
const scope = new AsyncLocalStorage<ErrorShape>();

export function withErrorShape<T>(shape: ErrorShape, fn: () => T): T {
  return scope.run(shape, fn);
}

/** The request's headers as Next holds them for the running route, read
 *  synchronously (next/headers only offers a promise). Null outside one. */
function requestHeaders(): { get(name: string): string | null } | null {
  try {
    const store = workUnitAsyncStorage.getStore() as { type?: string; headers?: { get(name: string): string | null } } | undefined;
    return store && store.type === "request" && store.headers ? store.headers : null;
  } catch {
    return null;
  }
}

/** Which body a refusal is answered with now. Legacy when nothing says
 *  otherwise: every request through the proxy carries the header, so only
 *  code the proxy never saw (unit tests calling a handler) falls back. */
export function currentErrorShape(): ErrorShape {
  const scoped = scope.getStore();
  if (scoped) return scoped;
  return requestHeaders()?.get(ERROR_SHAPE_HEADER) === "anthropic" ? "anthropic" : "legacy";
}

/** The resolved pin for a shared catch without a Request argument. */
export function errorVersion(): string | null {
  return requestHeaders()?.get(RESOLVED_VERSION_HEADER) ?? null;
}

/** Anthropic's error types, by HTTP status
 *  (https://docs.claude.com/en/api/errors). */
export function errorTypeFor(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 402) return "billing_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 413) return "request_too_large";
  if (status === 429) return "rate_limit_error";
  // A 503 is a fault of ours, said as one: `overloaded_error` is Claude being
  // busy, and Claude Code drops its message (platform gateway-door.ts).
  if (status === 529) return "overloaded_error";
  if (status >= 500) return "api_error";
  return "invalid_request_error";
}

/** A refusal's body in a shape. `extra` (a `code`, figures, `known`) goes
 *  inside `error` in Anthropic's shape, beside `error` in the old one.
 *  A `code` the shared catalog knows (foldrun-platform error-catalog.ts, the
 *  same one the gateway answers with) leads the message with what to do and
 *  adds `error.foldrun` — in Anthropic's shape only: the dashboard reads the
 *  old one and says its own words. */
export function errorBody(message: string, status: number, extra: Record<string, unknown> = {}, shape: ErrorShape = currentErrorShape(), brand: Brand = currentBrand()): Record<string, unknown> {
  // On CloudAgent's hosts the platform's own words are CloudAgent's
  // (runbook step 0, 7 Dec 2026: platform brand-words.ts); foldrun's as they were.
  if (shape === "legacy") return { error: sayInBrand(message, brand), ...extra };
  const e = typeof extra.code === "string" ? brandedError(foldrunError(extra.code), brand) : null;
  // `request_id` beside `error`, as Anthropic's API and the gateway answer:
  // the id on the `request-id` header (24 Dec 2026).
  const id = currentRequestId();
  return { type: "error", error: { type: errorTypeFor(status), message: sayInBrand(actionFirst(message, e), brand), ...extra, ...(e ? { foldrun: e } : {}) }, ...(id ? { request_id: id } : {}) };
}

/** The brand of the running request's Host (FOLDRUN_CLOUDAGENT_HOSTS);
 *  foldrun outside a request. */
export function currentBrand(): Brand {
  return brandForHost(requestHeaders()?.get("host"));
}

/** Anthropic's body back to the old one: the downgrade of the 2026-11-22
 *  change (api-version.ts), and what a client reading either can call. */
export function legacyErrorBody(body: unknown): unknown {
  const b = body as { type?: unknown; error?: unknown } | null;
  if (!b || b.type !== "error" || !b.error || typeof b.error !== "object") return body;
  const { type: _type, message, ...rest } = b.error as Record<string, unknown>;
  return { error: message, ...rest };
}
