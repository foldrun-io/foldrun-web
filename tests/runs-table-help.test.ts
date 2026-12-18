import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SelectionProvider } from "@/components/bulk-select";
import type { RunRow } from "@/components/runs-table";

mock.module(import.meta.resolve("next/navigation.js"), { namedExports: { useRouter: () => ({}) } });
const { RunsTable } = await import("@/components/runs-table");

test("test and conversation summary labels render as ordinary focusable docs links", () => {
  const run: RunRow = {
    id: "run-123", workspace: "desk", flow: "daily", status: "completed",
    startedAt: "2026-12-01T00:00:00Z", finishedAt: "2026-12-01T00:01:00Z", steps: [],
    test: true, context: { id: "conversation", key: "conversation", compaction: true },
  };
  const table = createElement(RunsTable, { runs: [run], tenant: "default", tenantParam: "", emptyDescription: "" });
  const html = renderToStaticMarkup(createElement(SelectionProvider, { ids: [], enabled: false, children: table }));
  for (const anchor of ["test-runs", "compaction"]) {
    const link = html.match(new RegExp(`<a [^>]*href="https://docs\\.foldrun\\.io/runs#${anchor}"[^>]*>`))?.[0];
    assert.ok(link, anchor);
    assert.doesNotMatch(link, /tabindex="-1"/i);
  }
});
