import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-account-files-"));
process.env.FOLDRUN_DATA = data;
test.after(() => fs.rmSync(data, { recursive: true, force: true }));
mock.module(new URL("../server/locale.ts", import.meta.url).href, { namedExports: { requestLocale: async () => "en" } });
let scope: string[] | null = null;
mock.module(new URL("../server/users.ts", import.meta.url).href, { namedExports: { viewerScope: async () => scope } });

const { default: AccountFilesPage } = await import("../app/dashboard/library/files/page.tsx");
const { EditorShell } = await import("../components/editor-shell.tsx");

const legacy = path.join(data, "acme/projects/desk");
fs.mkdirSync(path.join(legacy, "flows"), { recursive: true });
fs.writeFileSync(path.join(legacy, "AGENTS.md"), "---\nowner: Project owner\n---\n");
const selected = "projects/desk/flows/daily.md";
fs.writeFileSync(path.join(data, "acme", selected), '---\nmetadata: {"team@example.test": "help@example.test"}\n---\n');
const readme = "projects/desk/README.md";
const notes = "# Legacy project notes\nContact help@example.test for details.\n";
fs.writeFileSync(path.join(data, "acme", readme), notes);

const renderPage = (path = selected) => AccountFilesPage({ searchParams: Promise.resolve({ tenant: "acme", path }) });

test("legacy project files outside the editor allowlist still open in the read-only preview", async () => {
  const page = await renderPage(readme);
  assert.equal(page.props.selected, readme);
  assert.equal(page.props.workspace, undefined);
  assert.equal(page.props.content, null);
  assert.equal(page.props.viewer.props.text, notes);
  const html = renderToStaticMarkup(page.props.viewer);
  assert.match(html, /Contact <span>help<span>@<\/span>example\.test<\/span> for details\./);
  assert.doesNotMatch(html, /help@example\.test/);
});

test("a listed read-only preview refuses files and parent directories replaced by outside links", async (t) => {
  const outside = path.join(data, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "README.md"), "Outside the workspace");
  const workspace = path.join(data, "acme", "workspaces", "preview");
  for (const swapDirectory of [false, true]) {
    const folder = path.join(workspace, swapDirectory ? "parent" : "file");
    const file = path.join(folder, "README.md");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, "Inside the workspace");
    const listedFile = fs.realpathSync(file);
    const open = fs.openSync;
    const restore = t.mock.method(fs, "openSync", ((...args: Parameters<typeof open>) => {
      if (args[0] === file || args[0] === listedFile) {
        if (swapDirectory) {
          fs.renameSync(folder, `${folder}-old`);
          fs.symlinkSync(outside, folder, "dir");
        } else {
          fs.unlinkSync(file);
          fs.symlinkSync(path.join(outside, "README.md"), file, "file");
        }
      }
      return open(...args);
    }) as typeof open);
    try {
      const page = await renderPage(`workspaces/preview/${path.basename(folder)}/README.md`);
      assert.equal(page.props.selected, `workspaces/preview/${path.basename(folder)}/README.md`);
      assert.ok(fs.lstatSync(swapDirectory ? folder : file).isSymbolicLink());
      const preview = renderToStaticMarkup(page.props.viewer);
      assert.match(preview, /the file could not be read/);
      assert.doesNotMatch(preview, /Outside the workspace/);
    } finally {
      restore.mock.restore();
    }
  }
});

test("the account file view shows headers on legacy project paths and respects project scope", async () => {
  const page = await renderPage();
  assert.equal(page.props.workspace, "desk");
  assert.equal(page.props.selected, "flows/daily.md");
  assert.equal(page.props.treeSelected, selected);
  assert.deepEqual(page.props.documentHeader, { owner: "Project owner", metadata: { "team@example.test": "help@example.test" } });
  scope = ["other"];
  try {
    const scoped = await renderPage();
    assert.ok(!scoped.props.files.includes(selected));
    assert.equal(scoped.props.documentHeader, undefined);
  } finally {
    scope = null;
  }
});

test("the metadata preview splits email addresses in keys and values in server-rendered HTML", async () => {
  const page = await renderPage();
  const router = { bfcacheId: "", push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {}, hmrRefresh() {} };
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router },
    createElement(EditorShell, { ...page.props, viewer: "File preview" })));
  const metadata = html.match(/<pre[^>]*>(.*?)<\/pre>/s)?.[1];
  const treeLink = html.match(/<a[^>]*href="\/dashboard\/library\/files\?path=projects%2Fdesk%2Fflows%2Fdaily\.md[^"]*"[^>]*>/)?.[0];
  assert.match(treeLink ?? "", /\bbg-muted font-medium text-fg\b/);
  assert.ok(metadata);
  assert.match(metadata, /team<span>@<\/span>example\.test/);
  assert.match(metadata, /help<span>@<\/span>example\.test/);
  assert.deepEqual(JSON.parse(metadata.replace(/<[^>]*>/g, "").replaceAll("&quot;", '"')), page.props.documentHeader.metadata);
});
