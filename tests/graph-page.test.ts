import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { listFlows, REMOVED_SETTINGS, workspaceDir } from "@/lib/store";

mock.module(new URL("../server/locale.ts", import.meta.url).href, {
  namedExports: { requestLocale: async () => "en" },
});
mock.module(new URL("../app/dashboard/[workspace]/graph/graph-client.tsx", import.meta.url).href, {
  namedExports: { GraphClient: () => null },
});

test("the graph page gives GraphClient serializable flow steps and keeps server-side legacy metadata", async () => {
  const { default: GraphPage } = await import("../app/dashboard/[workspace]/graph/page.tsx");
  const workspace = `graph-page-${process.pid}`;
  const dir = workspaceDir("default", workspace);
  try {
    fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
    fs.writeFileSync(path.join(dir, "flows", "draft.md"), "1. [[writer]] — draft\n   model: sonnet\n   effort: high\n   retry: {times: 1, model: opus}\n");
    const page = await GraphPage({ params: Promise.resolve({ workspace }), searchParams: Promise.resolve({}) });
    const [flow] = page.props.flows;
    assert.equal(flow.steps[0].agent, "writer");
    assert.deepEqual(flow.steps[0].retryModels, ["opus"]);
    assert.deepEqual(Object.getOwnPropertySymbols(flow.steps[0]), []);
    const [serverFlow] = listFlows("default", workspace);
    assert.equal(serverFlow.steps[0][REMOVED_SETTINGS]?.model?.value, "sonnet");
    assert.equal(serverFlow.steps[0][REMOVED_SETTINGS]?.effort, "high");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
