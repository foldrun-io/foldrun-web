"use client";

// The sign-out button.

import { useState } from "react";
import { $t } from "@/i18n";
import { Toast } from "@foldrun/ui/react/toast";
import { signOut } from "@/components/open-organization";
import { buttonVariants } from "@foldrun/ui/react/button";

export function SignOutButton() {
  const [stillIn, setStillIn] = useState(false);
  return (
    <>
      {stillIn && <Toast ms={6000} onDone={() => setStillIn(false)}>{$t("components.user-menu.notSignedOut")}</Toast>}
      <button onClick={() => void signOut().then((out) => setStillIn(!out))} className={buttonVariants({ variant: "secondary" })}>
        {$t("settings.session.signOut")}
      </button>
    </>
  );
}
