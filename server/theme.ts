// The theme for this request: the signed-in person's choice; before anyone
// signs in, the choice made under the sign-in card (a cookie); else "system".
// Cached per render so the root layout and any page asking again share one
// session lookup.

import { cache } from "react";
import { cookies } from "next/headers";
import { verifySession, SESSION_COOKIE } from "@/server/users";
import { isTheme, themePreference, type Theme } from "@/components/theme-model";

/** components/auth-switches.tsx writes it; a plain word, read as one of three. */
const THEME_COOKIE = "foldrun_theme";

export const requestTheme = cache(async (): Promise<Theme> => {
  try {
    const jar = await cookies();
    const person = await verifySession(jar.get(SESSION_COOKIE)?.value);
    if (person) return themePreference(person.prefs);
    const chosen = jar.get(THEME_COOKIE)?.value;
    return isTheme(chosen) ? chosen : "system";
  } catch {
    // A theme is never worth an error page.
    return "system";
  }
});
