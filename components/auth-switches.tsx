"use client";

// Under the sign-in card, centred (FOL-765, as cloudhost's AuthCard): the
// theme switch (system → light → dark, its icon showing the choice) and, on
// a host that offers two languages, a button naming the other one. On an
// English-only host (.io) the language button draws nothing, as the
// language rule asks; the theme switch shows everywhere.
//
// Before anyone signs in, the theme lives in a cookie (server/theme.ts
// reads it when there is no session); after, the person's prefs win.

import { use, useEffect, useState } from "react";
import { Languages, Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { $t, currentLocale } from "@/i18n";
import { LocaleChoiceContext } from "@/i18n/locale-context";
import { chooseLocale } from "./language-switch";
import { THEMES, THEME_LABELS, isTheme, type Theme } from "./theme-model";

export const THEME_COOKIE = "foldrun_theme";
const YEAR = 60 * 60 * 24 * 365;
const ICON = { system: Monitor, light: Sun, dark: Moon } as const;

function ThemeSwitch() {
  // What the server drew (data-theme), read after mount so hydration matches.
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    const h = setTimeout(() => setTheme(isTheme(t) ? t : "system"), 0);
    return () => clearTimeout(h);
  }, []);
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  const label = $t("components.auth-switches.theme", { name: THEME_LABELS[theme] });
  const Icon = ICON[theme];
  return (
    <Tooltip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={label}
        className="text-fg-muted hover:text-fg"
        onClick={() => {
          const secure = location.protocol === "https:" ? "; secure" : "";
          document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=${YEAR}; samesite=lax${secure}`;
          document.documentElement.dataset.theme = next;
          setTheme(next);
        }}
      >
        <Icon className="size-4" aria-hidden />
      </Button>
    </Tooltip>
  );
}

function LanguageToggle() {
  const offered = use(LocaleChoiceContext);
  if (!offered) return null;
  const other = currentLocale() === "fa" ? "en" : "fa";
  const name = other === "fa" ? $t("components.language-switch.persian") : $t("components.language-switch.english");
  return (
    <Tooltip label={$t("components.language-switch.language")}>
      <Button type="button" variant="ghost" size="sm" lang={other} className="text-fg-muted hover:text-fg" onClick={() => chooseLocale(other)}>
        <Languages className="size-3.5" aria-hidden />
        <span>{name}</span>
      </Button>
    </Tooltip>
  );
}

export function AuthSwitches() {
  return (
    <>
      <LanguageToggle />
      <ThemeSwitch />
    </>
  );
}
