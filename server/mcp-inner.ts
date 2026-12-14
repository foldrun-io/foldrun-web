// The mark on an in-process call a /v1/mcp tool makes (server/mcp.ts) to the
// route it stands for. An AI app's OAuth access token opens /v1/mcp and, with
// this mark, the routes its tools call — and nothing else: the secret is made
// when the process starts, lives only in memory and is never sent anywhere, so
// no request from outside can carry it.
//
// On globalThis, so a route bundled apart from server/mcp.ts sees the same
// value rather than a second, different one.

import crypto from "node:crypto";

export const MCP_INNER_HEADER = "x-foldrun-mcp-inner";

const g = globalThis as { __foldrunMcpInner?: string };
g.__foldrunMcpInner ??= crypto.randomBytes(32).toString("hex");

export const mcpInnerSecret = (): string => g.__foldrunMcpInner!;

/** Whether a request is one of those in-process calls. */
export function isMcpInnerCall(headers: Headers): boolean {
  const v = headers.get(MCP_INNER_HEADER);
  if (!v) return false;
  const a = Buffer.from(v);
  const b = Buffer.from(mcpInnerSecret());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// What an in-process call's Idempotency-Key is fingerprinted on, when that is
// not the bytes it sends (server/idempotency.ts). A tool whose request
// changed shape with a release (decide_approval and message_run, 2026-12-14:
// `step` became `at`, `all` is always said) is fingerprinted on the shape the
// release before sent for the same tool call, so a retry of an unchanged
// call across a deploy replays its answer instead of a 422 (Codex r5).
// Only an in-process call can carry one: nothing from outside reaches this map.
const f = globalThis as { __foldrunMcpFingerprint?: WeakMap<Request, string> };
f.__foldrunMcpFingerprint ??= new WeakMap();

export function fingerprintAs(req: Request, body: unknown): void {
  f.__foldrunMcpFingerprint!.set(req, JSON.stringify(body));
}

/** The body an in-process call is fingerprinted on, or undefined: its own bytes. */
export function fingerprintBodyOf(req: Request): string | undefined {
  return f.__foldrunMcpFingerprint!.get(req);
}
