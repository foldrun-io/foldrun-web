import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { NextRequest } from "next/server";
import * as library from "@/lib/library";
import { groupHits, type FindHit } from "@/components/find-model";

mock.module("@/server/api", {
  namedExports: {
    requireCaller: async () => ({ tenant: "search-test", actor: { workspaces: null } }),
    errorResponse: (error: unknown) => { throw error; },
  },
});
mock.module("@/lib/library", {
  namedExports: {
    ...library,
    listLibrary: (_tenant: string, kind: string) => [{ name: `example-shared-${kind}`, path: "file.md", description: "Shared example" }],
  },
});

const { GET } = await import("../app/v1/organization/search/route.ts");

async function search(query: string): Promise<FindHit[]> {
  const url = new URL("http://localhost/v1/organization/search");
  url.searchParams.set("q", query);
  const response = await GET(new NextRequest(url));
  return (await response.json()).hits;
}

test("shared assets retain their API kinds and appear under one Library heading", async () => {
  const hits = await search("example-shared");
  assert.deepEqual(hits.map((hit) => hit.kind).sort(), ["hook", "knowledge", "memory", "skill", "tool"]);
  assert.deepEqual(groupHits(hits).map(({ kind, hits }) => [kind, hits.length]), [["library", 5]]);
});

test("documentation results use published prose and skip build metadata", async () => {
  const hits = await search("Ways in");
  const doors = hits.find((hit) => hit.href === "/dashboard/docs/doors?tenant=search-test");
  assert.match(doors?.subtitle ?? "", /^Anything outside foldrun can start your agents and flows/);
  assert.equal((await search("Every door an outside caller")).some((hit) => hit.href === "/dashboard/docs/doors?tenant=search-test"), false);
});
