// One page, no tabs (owner, 13 Dec 2026: "no tabs anywhere — every page is
// one menu item"). A page that used to split into tabs now stacks its parts
// as sections, each under its own heading, with a short list of links to
// them at the top. Old `?tab=x` links and `#anchor` links scroll to their
// section on the same page (ScrollToSection).

import Link from "@foldrun/ui/react/link";
import type { ReactNode } from "react";
import { digits } from "@/i18n";
import { ScrollToSection } from "./scroll-to-section";

export type SectionLink = { id: string; label: string; href?: string; badge?: number };

/** The links at the top of a page of sections: an in-page `#id`, or another page. */
export function OnThisPage({ items, label, routes }: { items: SectionLink[]; label: string; routes?: Record<string, string> }) {
  return (
    <nav aria-label={label} className="mb-8 flex flex-wrap gap-x-4 gap-y-2 border-b border-line pb-4 text-sm">
      <ScrollToSection routes={routes} />
      {items.map((i) => (
        <Link key={i.id} href={i.href ?? `#part-${i.id}`} className="text-fg-secondary hover:text-fg hover:underline">
          {i.label}
          {i.badge ? <span className="ms-1 text-xs tabular-nums text-fg-subtle">{digits(i.badge)}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** One part of the page, reachable as `#id`. */
export function PageSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    // `part-` keeps the section's id apart from a card inside it of the same name.
    <section id={`part-${id}`} aria-labelledby={`part-${id}-title`} className="mb-12 scroll-mt-20">
      <h2 id={`part-${id}-title`} className="mb-4 text-lg font-semibold text-fg">
        {title}
      </h2>
      {children}
    </section>
  );
}
