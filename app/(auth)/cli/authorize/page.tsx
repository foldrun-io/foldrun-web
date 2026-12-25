import { $t } from "@/i18n";
import { Suspense } from "react";
import { after } from "next/server";
import { AuthCard } from "../../brand";
import { CliAuthorize } from "./authorize";
import { logCliLoginOpened } from "@/server/cli-login";

import { requestLocale } from "@/server/locale";
/** `from=desktop`: Claude Desktop's sign-in, which is no CLI. The tab says what the page's heading does. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ from?: string | string[]; request?: string | string[] }> }) {
  await requestLocale();
  const { from, request } = await searchParams;
  return { title: from === "desktop" && !request ? $t("auth.cli-authorize-page.desktopSignIn") : $t("auth.cli-authorize-page.signInTheCli") };
}

// `foldrun login` sent the person here with a code in the URL. The page
// asks one question — is this your terminal? — and answers it to the row
// the CLI is polling. Nothing else happens here; there is nowhere to go on
// from it but back to the terminal.
export default async function CliAuthorizePage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  await requestLocale();
  // The link was opened (15 Dec 2026): said in the ops log, by the request's keyed reference, when its code
  // names a request that is waiting — so a sign-in whose page never opened reads apart from one whose
  // person got stuck before typing the code (Codex). Never stops the page.
  // After the page is sent (Next's after()): the lookup never takes the person's approval time (Codex).
  const linked = (await searchParams).code;
  if (typeof linked === "string" && linked) after(() => logCliLoginOpened(linked).catch(() => {}));
  return (
    <AuthCard>
      <Suspense>
        <CliAuthorize />
      </Suspense>
    </AuthCard>
  );
}
