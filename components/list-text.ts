// The kit's list and pager words in the page's language (@foldrun/ui 0.3.11
// takes them as `text`; left out, it says English). The kit fills {from},
// {to}, {total}, {page} and {pages} itself, in the locale's digits, so the
// messages are read here with those names standing in for their values.
import { $t, currentLocale } from "@/i18n";
import type { ListText } from "@foldrun/ui/react/list";

const KEEP = { from: "{from}", to: "{to}", total: "{total}", page: "{page}", pages: "{pages}" };

export function listText(): ListText {
  return {
    range: $t("components.list-text.range", KEEP),
    total: $t("components.list-text.total", KEEP),
    page: $t("components.list-text.page", KEEP),
    previous: $t("components.list-text.previous"),
    next: $t("components.list-text.next"),
    clear: $t("components.list-text.clear"),
    view: $t("components.list-text.view"),
    table: $t("components.list-text.table"),
    cards: $t("components.list-text.cards"),
    locale: currentLocale() === "fa" ? "fa-IR" : "en",
  };
}

/** A chronological list's two steps: Newer, then Older. */
export function newerOlder(): [string, string] {
  return [$t("components.list-text.newer"), $t("components.list-text.older")];
}

/** What a list says when a search finds nothing. */
export function listNoMatch(): string {
  return $t("components.list-text.noMatch");
}
