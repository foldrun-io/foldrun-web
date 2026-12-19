import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { SourceLinksView } from "../components/source-links.tsx";

test("the links panel renders file destinations, broken references and the empty backlinks section", () => {
  const html = renderToStaticMarkup(SourceLinksView({ workspace: "desk", tenant: "acme", graph: {
    path: "AGENTS.md", links: [
      { kind: "skill", name: "guide", path: "library/skills/guide.md", field: "skills", line: 2 },
      { kind: "agent", name: "missing", path: null, field: "step", line: 3 },
    ], backlinks: [],
  } }));
  for (const label of ["Links", "Backlinks", "Broken link", "No file links here.", "missing"]) assert.ok(html.includes(label));
  assert.match(html, /href="\/dashboard\/library\/edit\?tenant=acme&amp;kind=skills&amp;path=guide.md"/);
});
