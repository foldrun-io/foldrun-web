// What is not here: the dashboard keeps its frame, with a way back.
import { Compass } from "lucide-react";
import Link from "@foldrun/ui/react/link";
import { buttonVariants } from "@foldrun/ui/react/button";
import { EmptyState, Page } from "@foldrun/ui/react/page";
import { $t } from "@/i18n";
import { requestLocale } from "@/server/locale";

export default async function NotFound() {
  await requestLocale();
  return (
    <Page>
      <EmptyState
        icon={<Compass />}
        title={$t("app.not-found.title")}
        description={$t("app.not-found.inDashboard")}
        action={<Link href="/dashboard" className={buttonVariants({ variant: "primary" })}>{$t("app.not-found.toProjects")}</Link>}
      />
    </Page>
  );
}
