// An address nothing answers, outside the dashboard's frame.
import Link from "@foldrun/ui/react/link";
import { buttonVariants } from "@foldrun/ui/react/button";
import { $t } from "@/i18n";
import { requestLocale } from "@/server/locale";

export default async function NotFound() {
  await requestLocale();
  return (
    <main id="main" className="mx-auto flex min-h-svh max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="font-cal text-xl text-fg">{$t("app.not-found.title")}</h1>
      <p className="text-sm text-fg-muted">{$t("app.not-found.outside")}</p>
      <Link href="/dashboard" className={buttonVariants({ variant: "primary" })}>{$t("app.not-found.toDashboard")}</Link>
    </main>
  );
}
