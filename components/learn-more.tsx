import { $t, docsHref } from "@/i18n";
import type { ReactNode } from "react";

export function withLearnMore(copy: ReactNode, doc: string) {
  return (
    <>
      {copy}{" "}
      <a href={docsHref(doc)} className="whitespace-nowrap text-link hover:underline">
        {$t("common.learnMore")}
      </a>
    </>
  );
}
