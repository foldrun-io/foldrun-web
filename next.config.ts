import path from "node:path";
import type { NextConfig } from "next";
import { DEPLOY_BODY_LIMIT_BYTES } from "./server/body-limit";

// The dashboard compiles the runtime straight from its source: `@/lib/*` is
// ../foldrun-core/src/* (see tsconfig paths) and `@/docs-index` is
// ../foldrun-docs/index.ts. Those are sibling checkouts, one directory up, so
// the bundler's root is the folder holding all the foldrun-* repositories —
// otherwise Turbopack refuses to read a file "outside the project".
const root = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  turbopack: { root },
  // The kit (@foldrun/ui/react) ships as TypeScript source, shared with the
  // operator console: Next compiles it like the app's own files.
  transpilePackages: ["@foldrun/ui"],
  // The delivery-hook engine (core door.ts) is loaded by a worker thread
  // from node_modules at run time, by absolute path — never bundled.
  serverExternalPackages: ["quickjs-emscripten-core", "@jitl/quickjs-wasmfile-release-sync"],
  outputFileTracingRoot: root,
  // The same number proxy.ts refuses above (server/body-limit.ts): Next
  // truncates a body past this silently, so the proxy says 413 first.
  experimental: { proxyClientMaxBodySize: DEPLOY_BODY_LIMIT_BYTES },
  // No "X-Powered-By: Next.js" on every response (27 Oct 2026, ZAP 10037):
  // naming the framework helps nobody but someone matching it to a CVE.
  poweredByHeader: false,
  // Static files never pass through proxy.ts, so they get its two headers
  // that matter for them here (27 Oct 2026, ZAP 10021/90004).
  async rewrites() {
    return ["git.foldrun.io", "git.foldrun.dev", "git.cloudagent.ir"].flatMap(host =>
      ["info/refs", "git-upload-pack", "git-receive-pack"].map(rpc => ({
        source: "/:organization([a-zA-Z0-9_-]+).git/" + rpc,
        has: [{ type: "host" as const, value: host.replaceAll(".", "\\.") }],
        destination: "/v1/git/:organization.git/" + rpc,
      })));
  },
  async headers() {
    return [
      {
        source: "/_next/static/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Cross-Origin-Resource-Policy", value: "same-site" },
        ],
      },
    ];
  },
};

export default nextConfig;
