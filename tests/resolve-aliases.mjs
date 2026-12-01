// The resolve hook register.mjs installs. Mirrors tsconfig.json `paths`,
// and adds the `.ts` the bundler adds to an extensionless import.

import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

const root = path.resolve(import.meta.dirname, "..");
const ALIASES = [
  ["@/lib/", path.join(root, "..", "foldrun-core", "src") + "/"],
  ["@/platform/", path.join(root, "..", "foldrun-platform", "src") + "/"],
  ["@/docs-index", path.join(root, "..", "foldrun-docs", "index.ts")],
  ["@/", root + "/"],
];

const hasExtension = (s) => /\.[cm]?[jt]sx?$|\.json$/.test(s);

async function withExtension(specifier, context, next) {
  if (hasExtension(specifier)) return next(specifier, context);
  try {
    return await next(specifier, context);
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND" && err?.code !== "ERR_UNSUPPORTED_DIR_IMPORT") throw err;
    try {
      return await next(`${specifier}.ts`, context);
    } catch (again) {
      if (again?.code !== "ERR_MODULE_NOT_FOUND") throw again;
      // A component the bundler finds as .tsx, or a folder's index.
      try {
        return await next(`${specifier}.tsx`, context);
      } catch (third) {
        if (third?.code !== "ERR_MODULE_NOT_FOUND") throw third;
        return next(`${specifier}/index.ts`, context);
      }
    }
  }
}

export async function resolve(specifier, context, next) {
  // next's package has no exports map; the bundler adds the extension.
  if (/^next\/[a-z-]+$/.test(specifier)) return next(`${specifier}.js`, context);
  for (const [prefix, target] of ALIASES) {
    if (specifier === prefix || specifier.startsWith(prefix)) {
      const file = pathToFileURL(target + specifier.slice(prefix.length)).href;
      return withExtension(file, context, next);
    }
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) return withExtension(specifier, context, next);
  return next(specifier, context);
}

// Node strips types from .ts but does not read JSX, nor strip types under node_modules (the UI kit ships source): a .tsx file (a component a
// test renders with react-dom/server) is transpiled here, the way the bundler
// would, with the automatic runtime and no type check (npm run typecheck is that).
export async function load(url, context, next) {
  if (!/\.tsx(\?.*)?$/.test(url) && !/\/node_modules\/@foldrun\/[^?]*\.ts(\?.*)?$/.test(url)) return next(url, context);
  const ts = (await import("typescript")).default;
  const file = fileURLToPath(url.split("?")[0]);
  const out = ts.transpileModule(await readFile(file, "utf8"), {
    fileName: file,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return { format: "module", source: out.outputText, shortCircuit: true };
}
