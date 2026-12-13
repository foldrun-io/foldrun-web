// The mark the run socket (server/run-socket.ts) puts on the loopback call it
// makes to the REST route for a frame, so that route knows which door the
// start came through (a run.before hook reads `door: "socket"`, In/Out S3). The
// secret is made when the process starts, lives only in memory and is never
// sent off this machine; serve.mts and the routes share it through
// globalThis, so no request from outside can carry it.
//
// Plain Node, no `@/` import: run-socket.ts loads it outside Next's bundler.

import crypto from "node:crypto";

export const DOOR_MARK_HEADER = "x-foldrun-door-mark";

const g = globalThis as { __foldrunDoorMark?: string };
g.__foldrunDoorMark ??= crypto.randomBytes(32).toString("hex");

/** The header value the socket sends: `socket:<secret>`. */
export const socketDoorMark = (): string => `socket:${g.__foldrunDoorMark!}`;

/** Whether a request carries the socket's mark. */
export function isSocketCall(headers: Headers): boolean {
  const v = headers.get(DOOR_MARK_HEADER);
  if (!v) return false;
  const a = Buffer.from(v);
  const b = Buffer.from(socketDoorMark());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
