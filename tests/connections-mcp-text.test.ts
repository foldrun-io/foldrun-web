// The Connections form's MCP hint names the header to write. ICU reads
// `${name}` as "$" and then the value, so the placeholder is passed whole as
// one value: rendered in English and Persian, the header is literally
// `Bearer ${TRACKER}` (Codex, FOL-677).
//
//   node --import ./tests/register.mjs --test tests/connections-mcp-text.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { createTranslator } from "use-intl/core";
import en from "../messages/en/settings.json" with { type: "json" };
import fa from "../messages/fa/settings.json" with { type: "json" };

for (const [locale, messages] of [["en", en], ["fa", fa]] as const) {
  test(`${locale}: the MCP hint shows Authorization: Bearer \${NAME} as written`, () => {
    const t = createTranslator({ locale, messages: { settings: messages } as never, namespace: "settings.connections" as never });
    const text = String((t as unknown as { rich: (k: string, v: object) => unknown }).rich("mcpServerHow", {
      code: (chunks: unknown[]) => `[${chunks.join("")}]`,
      header: "Bearer ${TRACKER}",
      // $t adds the page's brand to every sentence (i18n/index.ts).
      brand: "foldrun",
    }) as unknown as string[] | string);
    assert.match(Array.isArray(text) ? text.join("") : text, /\[Authorization: Bearer \$\{TRACKER\}\]/);
  });
}
