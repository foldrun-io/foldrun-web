import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { withLearnMore } from "@/components/learn-more";

test("Learn more keeps the anchor on both CloudAgent locales and the dashboard fallback", () => {
  const root = globalThis as { document?: unknown };
  const slug = "secrets#scopes";
  try {
    root.document = { documentElement: { lang: "en", dataset: {} } };
    assert.match(renderToStaticMarkup(withLearnMore("Details", slug)), /href="https:\/\/docs\.foldrun\.io\/secrets#scopes"/);
    for (const [lang, prefix] of [["en", "en/"], ["fa", ""]]) {
      const element = { lang, dataset: { brand: "cloudagent", brandFacts: JSON.stringify({ docs: "https://docs.cloudagent.ir" }) } };
      root.document = { documentElement: element };
      assert.ok(renderToStaticMarkup(withLearnMore("Details", slug)).includes(`href="https://docs.cloudagent.ir/${prefix}${slug}"`));
    }
    root.document = { documentElement: { lang: "fa", dataset: { brand: "cloudagent" } } };
    assert.match(renderToStaticMarkup(withLearnMore("Details", slug)), /href="\/dashboard\/docs\/secrets#scopes"/);
  } finally {
    delete root.document;
  }
});
