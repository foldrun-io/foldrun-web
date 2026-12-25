import { currentLocale, digits } from "@/i18n";

type Progress = { done: number; total: number; style: "ring" | "count" };

/** A checklist's "5 of 10" for the kit's ChecklistCard. The kit writes that
 *  sentence itself, in English and Latin digits, and takes no text for it
 *  (@foldrun/ui 0.3.19). Its "count" style only prints the two values, so a
 *  Persian page is given that one with the digits already written: "۵/۱۰".
 *  Goes when the kit takes the words. */
export function checklistProgress(done: number, total: number, style: Progress["style"]): Progress {
  if (currentLocale() !== "fa") return { done, total, style };
  return { done: digits(done), total: digits(total), style: "count" } as unknown as Progress;
}
