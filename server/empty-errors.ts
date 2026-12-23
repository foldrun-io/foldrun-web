// No /v1 refusal goes out with nothing in it (24 Dec 2026). Next answers a
// method a route does not have with an empty 405, and serve.mts a request
// that threw with an empty 500; a client then has a status and no reason.
// The body is written where the answer ends, so it holds for every route.

import type http from "node:http";
import { errorBody } from "./error-shape.ts";

const WORDS: Record<number, (method: string, path: string) => string> = {
  404: (m, p) => `no route ${m} ${p} — the routes are listed at /v1/openapi.json`,
  405: (m, p) => `${m} is not a method of ${p} — the routes and their methods are listed at /v1/openapi.json`,
};

/** The API's own JSON paths: git's smart HTTP speaks its own protocol. */
const speaksJson = (path: string): boolean => (path === "/v1" || path.startsWith("/v1/")) && !path.startsWith("/v1/git/");

/** Give `res` a JSON error if it ends as a refusal with no body and no type. */
export function fillEmptyErrors(method: string | undefined, path: string, res: http.ServerResponse): void {
  if (!speaksJson(path) || method === "HEAD") return;
  const end = res.end.bind(res) as (...args: unknown[]) => http.ServerResponse;
  let wrote = false;
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  res.write = ((...args: unknown[]) => ((wrote = true), write(...args))) as typeof res.write;
  res.end = ((...args: unknown[]) => {
    const chunk = typeof args[0] === "function" ? undefined : args[0];
    const empty = !wrote && (chunk === undefined || chunk === null || (chunk as { length?: number }).length === 0);
    if (!empty || res.headersSent || res.statusCode < 400 || res.hasHeader("content-type")) return end(...args);
    const said = WORDS[res.statusCode]?.(method ?? "GET", path) ?? (res.statusCode >= 500 ? "something went wrong on our side; try again in a moment" : "the request was refused");
    const body = Buffer.from(JSON.stringify(errorBody(said, res.statusCode, {}, "anthropic")));
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-length", body.length);
    const done = args.find((a) => typeof a === "function");
    return done ? end(body, done) : end(body);
  }) as typeof res.end;
}
