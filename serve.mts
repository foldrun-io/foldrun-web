// The dashboard and API server: Next.js, plus the run socket (FOL-687).
//
// `next start` answers HTTP but gives an app route no way to take a WebSocket
// upgrade, so the web image starts this instead (foldrun-infra Dockerfile,
// self-hosting/Dockerfile): one http.Server, every request to Next exactly as
// `next start` would, and an upgrade to /v1/projects/{workspace}/socket to
// the run socket's door (server/run-socket.ts). Any other upgrade is closed:
// production has no other WebSocket.
//
// Started as `node --experimental-strip-types --no-warnings serve.mts` from
// foldrun-web/, built first (`next build`). PORT (default 3900) as `-p` was.
// Under `next start` the socket is simply not served.
//
// Nothing here writes to stdout or stderr after Next has started: the web's
// log boundary (instrumentation.ts) owns them from then on.

import http from "node:http";
import next from "next";
import { createRunSocketDoor } from "./server/run-socket.ts";
import { SERVER_TIMEOUTS, drainMs } from "./server/serve-config.ts";
import { fillEmptyErrors } from "./server/empty-errors.ts";
import { accessLine, loggedPath, newRequestId, pathOf, withAccessLog } from "./server/access-log.ts";

const port = Number(process.env.PORT || 3900);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  process.stderr.write("serve: PORT is not a port number\n");
  process.exit(1);
}

const server = http.createServer();
// The timeouts `next start` ran with (server/serve-config.ts).
server.keepAliveTimeout = SERVER_TIMEOUTS.keepAliveTimeout;
server.headersTimeout = SERVER_TIMEOUTS.headersTimeout;
server.requestTimeout = SERVER_TIMEOUTS.requestTimeout;
const app = next({ dev: false, dir: import.meta.dirname, hostname: "localhost", port, httpServer: server });
const handle = app.getRequestHandler();
// The door reaches this server's own routes on loopback.
const door = createRunSocketDoor({ upstream: { host: "127.0.0.1", port } });

server.on("request", (req, res) => {
  // One line per API request when its answer has ended (server/access-log.ts).
  const startedAt = performance.now();
  // Its id, for every request the access line is for (/v1, and the share
  // links /s/<token>): on the answer (every route's and every refusal's, the
  // proxy's included: set before Next writes any header) and on the line.
  const requestId = loggedPath(pathOf(req.url)) ? newRequestId() : undefined;
  if (requestId) res.setHeader("request-id", requestId);
  // Inside the request's scope, so an answer filled in carries its id.
  const { result, seen } = withAccessLog(() => (fillEmptyErrors(req.method, pathOf(req.url), res), handle(req, res)), requestId);
  res.once("close", () => accessLine(req.method, req.url, res.statusCode, startedAt, seen, requestId));
  void result.catch(() => {
    // Part of the answer already sent: cut it, so the client sees a broken
    // transfer rather than a short body that looks complete (Codex, FOL-687).
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = 500;
    res.end();
  });
});
const onUpgrade = (req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
  socket.on("error", () => socket.destroy());
  if (door.handleUpgrade(req, socket, head)) return;
  socket.destroy();
};
// Every upgrade goes to the door alone. Next attaches its own "upgrade"
// listener to this server at its first request (NextCustomServer
// setupWebSocketHandler, through req.socket.server even without httpServer),
// and that one ends the socket of any app route — before the door's async
// credential check could answer. So the event is taken here, not listened to.
// Node decides whether a request is an upgrade partly by the server's
// "upgrade" listener count: one is here from the start, so a handshake that
// is the first request after a start is never taken for a plain request.
server.on("upgrade", () => {});
const nodeEmit = server.emit;
server.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
  if (event === "upgrade") {
    onUpgrade(...(args as [http.IncomingMessage, import("node:stream").Duplex, Buffer]));
    return true;
  }
  return nodeEmit.call(this, event, ...args);
} as typeof server.emit;

await app.prepare();
server.listen(port);

// A rolling deploy: tell every socket to reconnect (1001), stop taking new
// connections, let the requests in flight finish (as `next start` does), then
// close Next. A request still open after the drain window (a run's event
// stream never ends on its own) is cut, and the process leaves before the
// pod's grace runs out and SIGKILL lands (server/serve-config.ts).
const DRAIN_MS = drainMs(process.env.FOLDRUN_DRAIN_MS);
let stopping = false;
const stop = (signal: NodeJS.Signals) => {
  if (stopping) return;
  stopping = true;
  door.closeAll();
  const code = signal === "SIGINT" ? 130 : 143;
  const timer = setTimeout(() => process.exit(code), DRAIN_MS);
  timer.unref();
  server.close(() => {
    void app
      .close()
      .catch(() => {})
      .finally(() => process.exit(code));
  });
  server.closeIdleConnections();
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
