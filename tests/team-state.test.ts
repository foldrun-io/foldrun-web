// The team's State page (owner, 6 Dec 2026: State a door on the team sidebar
// "like knowledge and memory"): every project's state/ files in one list, each
// row opening the file on its own project's State page.
//
//   node --import ./tests/register.mjs --test tests/team-state.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-team-state-"));
process.env.FOLDRUN_DEV_NO_AUTH = "1";
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

// Outside a request: the page's locale and viewer are the request's, so they are given here.
mock.module(new URL("../server/locale.ts", import.meta.url).href, { namedExports: { requestLocale: async () => "en" } });
let scope: string[] | null = null;
mock.module(new URL("../server/users.ts", import.meta.url).href, { namedExports: { viewerScope: async () => scope } });
const { workspaceDir } = await import("@/lib/store");
const { listStateFiles } = await import("../server/state-files.ts");
const page = (await import("../app/dashboard/library/state/page.tsx")) as unknown as { default: (p: { searchParams: Promise<{ tenant?: string }> }) => Promise<unknown> };

const put = (ws: string, rel: string, body: string) => {
  const f = path.join(workspaceDir("acme", ws), rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
};
put("desk", "AGENTS.md", "# desk\n");
put("desk", "state/cursor.json", "{}\n");
put("desk", "state/feeds/seen.csv", "url\na\n");
put("blog", "AGENTS.md", "# blog\n");
put("blog", "state/last.txt", "x");
put("empty", "AGENTS.md", "# empty\n");

/** The first element in a rendered tree whose props carry `rows`. */
function rowsOf(node: unknown): { key: string; href: string; name: string }[] | null {
  if (!node || typeof node !== "object") return null;
  const props = (node as { props?: Record<string, unknown> }).props;
  if (props && Array.isArray(props.rows)) return props.rows as { key: string; href: string; name: string }[];
  for (const child of [props?.children].flat()) {
    const found = rowsOf(child);
    if (found) return found;
  }
  return null;
}

test("a project's state files: every file under state/, by path, nested folders included", () => {
  const files = listStateFiles(workspaceDir("acme", "desk"));
  assert.deepEqual(files.map((f) => f.path), ["state/cursor.json", "state/feeds/seen.csv"]);
  assert.equal(files[1].name, "feeds/seen.csv");
  assert.equal(files[1].size, 6);
  assert.deepEqual(listStateFiles(workspaceDir("acme", "empty")), []);
});

test("the team page lists every project's state files, each opening on its own project's State page", async () => {
  const rows = rowsOf(await page.default({ searchParams: Promise.resolve({ tenant: "acme" }) }));
  assert.ok(rows, "the page renders a list");
  assert.deepEqual(rows!.map((r) => r.key).sort(), ["blog/state/last.txt", "desk/state/cursor.json", "desk/state/feeds/seen.csv"]);
  const seen = rows!.find((r) => r.key === "desk/state/feeds/seen.csv")!;
  assert.equal(seen.href, "/dashboard/desk/assets?kind=state&tenant=acme&open=state%2Ffeeds%2Fseen.csv");
  assert.equal(seen.name, "feeds/seen.csv");
});

test("a member limited to some projects sees only their state files", async () => {
  scope = ["blog"];
  try {
    const rows = rowsOf(await page.default({ searchParams: Promise.resolve({ tenant: "acme" }) }));
    assert.deepEqual(rows!.map((r) => r.key), ["blog/state/last.txt"]);
  } finally {
    scope = null;
  }
});
