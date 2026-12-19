import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-rename-render-"));
process.env.FOLDRUN_DATA = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const locale = await import("../server/locale.ts");
mock.module(new URL("../server/locale.ts", import.meta.url).href, {
  namedExports: { ...locale, requestLocale: async () => "en" },
});
const fresh = await import("../server/fresh.ts");
mock.module(new URL("../server/fresh.ts", import.meta.url).href, {
  namedExports: { ...fresh, freshenDashboardProject: async () => "team" },
});
const users = await import("../server/users.ts");
mock.module(new URL("../server/users.ts", import.meta.url).href, {
  namedExports: { ...users, viewerRole: async () => "admin", viewerScope: async () => null },
});

const { KINDS } = await import("@/lib/kinds");
const { PathRename } = await import("../components/path-rename.tsx");
const { AssetMenu } = await import("../app/dashboard/[workspace]/assets/asset-row.tsx");
const { default: Agent } = await import("../app/dashboard/[workspace]/agents/[agent]/page.tsx");
const { default: Flows } = await import("../app/dashboard/[workspace]/flows/page.tsx");
const { default: Assets } = await import("../app/dashboard/[workspace]/assets/page.tsx");
const { default: Library } = await import("../app/dashboard/library/page.tsx");
const { default: Evals } = await import("../app/dashboard/[workspace]/evals/page.tsx");
const { FileBrowser } = await import("../components/file-browser.tsx");
const workspace = "desk",
  tenant = "team";
const project = path.join(root, tenant, "workspaces", workspace);
for (const k of Object.values(KINDS)) {
  const folders = [project];
  if (k.scopes.includes("account")) folders.push(path.join(root, tenant, "library"));
  for (const dir of folders) {
    const full = path.join(dir, k.file("example"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, k.template("example", { firstAgent: "example" }));
  }
}
const props = { params: Promise.resolve({ workspace, agent: "example" }) };
function controls(node: unknown): ReactNode[] {
  if (Array.isArray(node)) return node.flatMap(controls);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  if (node.type === PathRename || node.type === AssetMenu) return [node];
  const rows = node.props.rows as { action?: ReactNode }[] | undefined;
  return [node.props.children, node.props.actions, rows?.map((r) => r.action)].flatMap(controls);
}
function render(node: ReactNode) {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: Object.create(null), children: node }));
}
test("agent and flow pages render the rename action", async () => {
  for (const page of [
    await Agent({ ...props, searchParams: Promise.resolve({ tenant }) }),
    await Flows({ ...props, searchParams: Promise.resolve({ tenant, flow: "example", file: "example.md" }) }),
  ]) {
    assert.match(render(controls(page)), />Rename<\/button>/);
  }
});
test("project and library rows render Rename for all five asset kinds", async () => {
  for (const kind of ["skills", "tools", "hooks", "knowledge", "memory"]) {
    const searchParams = Promise.resolve({ tenant, kind });
    for (const page of [await Assets({ ...props, searchParams }), await Library({ searchParams })]) {
      assert.match(render(controls(page)), />Rename<\/button>/, kind);
    }
  }
});
test("eval details and both storage row kinds render Rename", async () => {
  assert.match(
    render(await Evals({ ...props, searchParams: Promise.resolve({ tenant, eval: "example" }) })),
    />Rename<\/button>/,
  );
  const base = {
    workspace,
    sha: "a",
    by: "user:a",
    mime: "text/plain",
    size: 1,
    updatedAt: new Date(0).toISOString(),
    share: null,
  };
  const files = ["note.txt", "drafts/note.txt"].map((path) => ({ ...base, path }));
  const browser = createElement(FileBrowser, {
    desks: [{ workspace, files }],
    tenant,
    now: 1,
    canShare: false,
    single: true,
  });
  assert.equal(render(browser).match(/>Rename<\/button>/g)?.length, 2);
});
