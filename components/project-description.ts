import { $t, currentLocale, MESSAGES } from "@/i18n";

/** The line a new project's AGENTS.md is born with (core starter.ts) is ours,
 *  not the person's: a Persian page says it in Persian. The English sentence
 *  in the language file is that line, word for word (tests/persian-numbers.test.ts).
 *  Anything a person wrote is shown as written. */
export function projectDescription(description: string): string {
  if (currentLocale() !== "fa") return description;
  const ours = MESSAGES.components["project-description"];
  if (description === ours.blank) return $t("components.project-description.blank");
  if (description === ours.starter) return $t("components.project-description.starter");
  return description;
}
