import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../components/markdown.tsx";
import { MarkdownCodeBlock } from "../components/markdown-code-block.tsx";

test("a fenced code block has no tab stop before overflow is measured", () => {
  const html = renderToStaticMarkup(Markdown({ text: "```\nshort example\n```" }));
  assert.match(html, /<pre[^>]*><code[^>]*>short example<\/code><\/pre>/);
  assert.doesNotMatch(html, /tabindex/i);
});

test("a code block gains and loses its tab stop as container or content width changes", (t) => {
  let resize: () => void = () => assert.fail("no resize observer attached");
  const observed: unknown[] = [];
  let disconnected = false;
  class FakeResizeObserver {
    constructor(update: () => void) { resize = update; }
    observe(target: unknown) { observed.push(target); }
    disconnect() { disconnected = true; }
  }
  Object.defineProperty(globalThis, "ResizeObserver", { value: FakeResizeObserver, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "ResizeObserver"));

  const code = {};
  const pre = {
    firstElementChild: code,
    clientWidth: 200,
    scrollWidth: 200,
    tabIndex: undefined as number | undefined,
    removeAttribute(name: string) {
      assert.equal(name, "tabindex");
      this.tabIndex = undefined;
    },
  };
  const cleanup = MarkdownCodeBlock({ text: "example" }).props.ref(pre);
  assert.deepEqual(observed, [pre, code]);
  assert.equal(pre.tabIndex, undefined);

  pre.clientWidth = 100;
  resize();
  assert.equal(pre.tabIndex, 0);

  pre.scrollWidth = 100;
  resize();
  assert.equal(pre.tabIndex, undefined);

  cleanup();
  assert.equal(disconnected, true);
});
