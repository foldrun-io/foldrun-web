// The path aliases tsconfig.json gives the dashboard — `@/lib/*` is core,
// `@/platform/*` the platform, `@/*` this repo — resolved for node --test,
// which reads no tsconfig. Registered once by the test script, so a test
// can import a route helper the way the route does instead of reaching
// across repos by relative path.

import { register } from "node:module";
import { pathToFileURL } from "node:url";

register("./resolve-aliases.mjs", pathToFileURL(import.meta.filename));

// The hosted suite runs with FOLDRUN_RUN_ISOLATION=k8s, so deleting an
// organization clears its pods with kubectl first. No test may reach the
// cluster this computer's kubectl context names: a fake that succeeds, unless
// a test brings its own.
process.env.FOLDRUN_KUBECTL ??= "true";
