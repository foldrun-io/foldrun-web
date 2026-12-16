import { $t } from "@/i18n";
import { Suspense } from "react";
import { AuthCard } from "../../brand";
import { CliCallback } from "./callback";
import { requestLocale } from "@/server/locale";

export async function generateMetadata() {
  await requestLocale();
  return { title: $t("auth.cli-callback-page.title") };
}

// Where `foldrun login` sends the browser when the terminal has no browser of its own to come back to (a
// server over SSH): the code to paste into the terminal, `code#state`, as Claude Code's own sign-in shows it.
// The code is useless without the verifier the terminal holds.
export default async function CliCallbackPage() {
  await requestLocale();
  return (
    <AuthCard>
      <Suspense>
        <CliCallback />
      </Suspense>
    </AuthCard>
  );
}
