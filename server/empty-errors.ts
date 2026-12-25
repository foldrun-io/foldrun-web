// No /v1 refusal goes out with nothing in it (24 Dec 2026). Next answers a
// method a route does not have with an empty 405, and serve.mts a request
// that threw with an empty 500; a client then has a status and no reason.
// The body is written where the answer ends, so it holds for every route.
//
// serve.mts loads this in plain Node, before Next: nothing here may import a
// `@/…` path or Next's internals (error-shape.ts does both), or the server
// does not start. tests/v1-unknown-route.test.ts loads it that way.

import type http from "node:http";
import { currentRequestId } from "./access-log.ts";

const WORDS: Record<number, (method: string, path: string) => string> = {
  404: (m, p) => `no route ${m} ${p} — the routes are listed at /v1/openapi.json`,
  405: (m, p) => `${m} is not a method of ${p} — the routes and their methods are listed at /v1/openapi.json`,
};

/** The API's own JSON paths: git's smart HTTP speaks its own protocol. */
const speaksJson = (path: string): boolean => (path === "/v1" || path.startsWith("/v1/")) && !path.startsWith("/v1/git/");

/** The first version whose errors are Anthropic's objects (api-version.ts
 *  errorShapeFor; the test holds the two together). */
export const OBJECT_ERRORS_SINCE = "2026-11-22";

/** Does this caller read `error` as a string? A page of the dashboard (it
 *  renders it: an object there breaks the page), or an older version asked
 *  for. An account's own pin is not known here: only the header is. */
export function readsStringErrors(headers: http.IncomingHttpHeaders): boolean {
  const version = headers["foldrun-version"];
  if (typeof version === "string" && /^\d{4}-\d{2}-\d{2}$/.test(version) && version < OBJECT_ERRORS_SINCE) return true;
  if (headers.authorization || headers["x-api-key"]) return false;
  return !!(headers["sec-fetch-site"] || headers.origin || headers.cookie);
}

/** Give `res` a JSON error if it ends as a refusal with no body and no type. */
export function fillEmptyErrors(req: Pick<http.IncomingMessage, "method" | "headers">, path: string, res: http.ServerResponse): void {
  const method = req.method;
  if (!speaksJson(path) || method === "HEAD") return;
  // Cloudflare answers an origin's 502 or 504 with its own page ("error code:
  // 502"), and what we said is lost; a 503 goes through with its body and is
  // retried the same way. foldrun-platform src/edge-status.ts is the gateway's.
  if (req.headers["cf-ray"]) {
    const head = res.writeHead.bind(res) as (...args: unknown[]) => http.ServerResponse;
    res.writeHead = ((status: number, ...rest: unknown[]) => head(status === 502 || status === 504 ? 503 : status, ...rest)) as typeof res.writeHead;
  }
  const end = res.end.bind(res) as (...args: unknown[]) => http.ServerResponse;
  let wrote = false;
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  res.write = ((...args: unknown[]) => ((wrote = true), write(...args))) as typeof res.write;
  // Next's compression sends the headers of an answer just before it calls the
  // end below (_implicitHeader), which would fix it as a body-less one: an
  // untyped refusal's headers wait for its first byte, or for that end.
  const waits = () => !wrote && res.statusCode >= 400 && !res.hasHeader("content-type");
  const inner = res as unknown as { _implicitHeader(): void };
  const implicit = inner._implicitHeader.bind(res);
  inner._implicitHeader = () => (waits() ? undefined : implicit());
  const flush = res.flushHeaders.bind(res);
  res.flushHeaders = () => (waits() ? undefined : flush());
  res.end = ((...args: unknown[]) => {
    const chunk = typeof args[0] === "function" ? undefined : args[0];
    const empty = !wrote && (chunk === undefined || chunk === null || (chunk as { length?: number }).length === 0);
    if (!empty || res.headersSent || res.statusCode < 400 || res.hasHeader("content-type")) {
      wrote = true;
      return end(...args);
    }
    const said = WORDS[res.statusCode]?.(method ?? "GET", path.slice(0, 200)) ?? (res.statusCode >= 500 ? "something went wrong on our side; try again in a moment" : "the request was refused");
    // Off the header: an answer ended outside the request's scope has no other.
    const id = currentRequestId() ?? (res.getHeader("request-id") as string | undefined);
    const type = res.statusCode === 404 ? "not_found_error" : res.statusCode >= 500 ? "api_error" : "invalid_request_error";
    const body = Buffer.from(JSON.stringify(readsStringErrors(req.headers) ? { error: said } : { type: "error", error: { type, message: said }, ...(id ? { request_id: id } : {}) }));
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-length", body.length);
    const done = args.find((a) => typeof a === "function");
    return done ? end(body, done) : end(body);
  }) as typeof res.end;
}
