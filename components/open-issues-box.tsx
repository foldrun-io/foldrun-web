// "N open issues" at the top of a Monitor page (owner, 13 Dec 2026), linking
// to the matching Issues page: the team's Monitor to the team's Issues, a
// project's to the project's. Open is the Issues page's Open tab (open and
// acknowledged), so the two numbers agree.

import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { Callout } from "@foldrun/ui/react/page";
import { buttonVariants } from "@foldrun/ui/react/button";
import { AlertTriangle, CheckCircle2, ChevronRight } from "lucide-react";

export function OpenIssuesBox({ count, href }: { count: number; href: string }) {
  return (
    <Callout
      tone={count > 0 ? "warning" : "neutral"}
      icon={count > 0 ? <AlertTriangle /> : <CheckCircle2 />}
      className="items-center"
      actions={
        <Link href={href} className={buttonVariants({ variant: "secondary", size: "sm" })}>
          {$t("components.open-issues-box.viewIssues")}
          <ChevronRight aria-hidden />
        </Link>
      }
    >
      <span className="font-medium">{$t("components.open-issues-box.openIssues", { count })}</span>
    </Callout>
  );
}
