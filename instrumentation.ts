// Next.js runs this once per server process. The boot sequence itself lives
// in the platform (foldrun-platform/src/boot.ts) so the worker can run it
// from its own entrypoint without a Next.js server around it; this hook is
// the web's call into it, plus the two one-time imports of files the web
// layer owns (users.json, keys.json).
export async function register() {
  // Node-only code is imported, never compiled into the Edge build
  // (instrumentation-node.ts): Next calls register in every runtime.
  if (process.env.NEXT_RUNTIME === "nodejs") await (await import("./instrumentation-node.ts")).registerNode();
}
