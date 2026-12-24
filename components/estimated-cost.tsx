import { Tooltip } from "@foldrun/ui/react/tooltip";
import { $t } from "@/i18n";

/** Beside a cost read from a step's, try's or eval's costUsd, when it was
 *  recorded with `costEstimated`: a model in it has no row on the price
 *  list. Nothing otherwise. Never beside a charged amount (that is exact),
 *  nor a run's unsettled "≈" amount, which says its own thing. */
export function EstimatedCost({ when }: { when?: boolean }) {
  if (!when) return null;
  return (
    <>
      {" "}
      <Tooltip label={estimatedCostHelp()}>
        {/* above a row's own link, so the pointer reaches it */}
        <span tabIndex={0} className="relative z-10 cursor-help font-normal text-fg-muted underline decoration-dotted underline-offset-2">{$t("components.estimated-cost.estimated")}</span>
      </Tooltip>
    </>
  );
}

export const estimatedCostHelp = () => $t("components.estimated-cost.help");
