// The dashboard and API server: Next.js, plus the run socket (FOL-687).
//
// `next start` answers HTTP but gives an app route no way to take a WebSocket
// upgrade, so the web image starts this instead (foldrun-infra Dockerfile,
// self-hosting/Dockerfile): one http.Server, every request to Next exactly as
// `next start` would, and an upgrade to /v1/workspaces/{workspace}/socket to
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

const port = Number(process.env.PORT || 3900);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  process.stderr.write("serve: PORT is not a port number\n");
  process.exit(1);
}

const server = http.createServer();
const app = next({ dev: false, dir: import.meta.dirname, hostname: "localhost", port, httpServer: server });
const handle = app.getRequestHandler();
// The door reaches this server's own routes on loopback.
const door = createRunSocketDoor({ upstream: { host: "127.0.0.1", port } });

server.on("request", (req, res) => {
  void handle(req, res).catch(() => {
    if (!res.headersSent) res.statusCode = 500;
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
// requests, and leave once the open ones finish — at most 10 s, as `next
// start` gives itself before Kubernetes' grace runs out.
let stopping = false;
const stop = (signal: NodeJS.Signals) => {
  if (stopping) return;
  stopping = true;
  door.closeAll();
  const code = signal === "SIGINT" ? 130 : 143;
  const timer = setTimeout(() => process.exit(code), 10_000);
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
