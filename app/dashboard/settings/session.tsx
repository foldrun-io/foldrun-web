"use client";

// The sign-out button.

import { $t } from "@/i18n";
import { signOut } from "@/components/open-organization";
import { buttonVariants } from "@foldrun/ui/react/button";

export function SignOutButton() {
  return (
    <button onClick={() => void signOut()} className={buttonVariants({ variant: "secondary" })}>
      {$t("settings.session.signOut")}
    </button>
  );
}
