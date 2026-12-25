// The component kit's own words (@foldrun/ui, react/words) in the page's
// language: Cancel on a dialog, Close, Table and Cards, "Nothing matches.".
// Set once in app/layout.tsx; a component's own prop still wins.
import { $t } from "@/i18n";
import type { KitWords } from "@foldrun/ui/react/words";

export function kitWords(): KitWords {
  return {
    cancel: $t("components.kit-words.cancel"),
    confirm: $t("components.kit-words.confirm"),
    close: $t("components.kit-words.close"),
    clear: $t("components.kit-words.clear"),
    hide: $t("components.kit-words.hide"),
    search: $t("components.kit-words.search"),
    noMatch: $t("components.kit-words.noMatch"),
    view: $t("components.kit-words.view"),
    table: $t("components.kit-words.table"),
    cards: $t("components.kit-words.cards"),
    name: $t("components.kit-words.name"),
    actions: $t("components.kit-words.actions"),
    sections: $t("components.kit-words.sections"),
    previousMonth: $t("components.kit-words.previousMonth"),
    nextMonth: $t("components.kit-words.nextMonth"),
    dateAndTime: $t("components.kit-words.dateAndTime"),
    time: $t("components.kit-words.time"),
    copyThisLink: $t("components.kit-words.copyThisLink"),
    link: $t("components.kit-words.link"),
    done: $t("components.kit-words.done"),
    choose: $t("components.kit-words.choose"),
    pickADate: $t("components.kit-words.pickADate"),
  };
}
