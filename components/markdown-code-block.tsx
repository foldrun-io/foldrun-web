"use client";

function observeOverflow(pre: HTMLPreElement | null) {
  if (!pre) return;

  const updateTabIndex = () => {
    if (pre.scrollWidth > pre.clientWidth) pre.tabIndex = 0;
    else pre.removeAttribute("tabindex");
  };

  updateTabIndex();
  const observer = new ResizeObserver(updateTabIndex);
  observer.observe(pre);
  // The code can grow without resizing its scroll container.
  if (pre.firstElementChild) observer.observe(pre.firstElementChild);
  return () => observer.disconnect();
}

export function MarkdownCodeBlock({ text }: { text: string }) {
  return (
    <pre ref={observeOverflow} className="my-2 overflow-x-auto rounded-lg bg-ink p-3 text-xs leading-relaxed text-on-ink">
      <code className="block w-max">{text}</code>
    </pre>
  );
}
