import { $t, docsHref } from "@/i18n";
import type { ReactNode } from "react";

export function withLearnMore(copy: ReactNode, doc: string) {
  return (
    <>
      {copy}{" "}
      <a href={docsHref(doc)} className="whitespace-nowrap text-link underline underline-offset-2">
        {$t("common.learnMore")}
      </a>
    </>
  );
}
