import type { Metadata } from "next";
import { Geist, Geist_Mono, Vazirmatn } from "next/font/google";
import "./globals.css";
import { requestTheme } from "@/server/theme";
import { $t, brandName, currentDir } from "@/i18n";
import { PageLocale } from "@/i18n/persian-provider";
import { DirectionProvider } from "@foldrun/ui/react/direction";
import { WordsProvider } from "@foldrun/ui/react/words";
import { kitWords } from "@/components/kit-words";
import { brandWordsOf, requestBrand, requestLocale, requestLocaleChoice } from "@/server/locale";
import { BusyRetry } from "@/components/busy-retry";

const sans = Geist({
  variable: "--font-sans-ui",
  subsets: ["latin"],
});

const mono = Geist_Mono({
  variable: "--font-mono-ui",
  subsets: ["latin"],
});

// Persian pages are set in Vazirmatn (owner, 27 Nov 2026). Not preloaded: an
// English page never asks for it, and a Persian one fetches it by the rule in
// globals.css. Latin letters inside Persian text stay in Geist.
const persian = Vazirmatn({
  variable: "--font-fa-ui",
  subsets: ["arabic"],
  preload: false,
});

// The pitch moved to site/. This title is what a signed-in person sees in a
// browser tab full of tabs, so it names the product, not the argument for it.
export async function generateMetadata(): Promise<Metadata> {
  await requestLocale();
  return { title: brandName(), description: $t("app.layout.agentsAreJustFoldersWriteThem") };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  await requestLocale();
  // Light, dark or system — the signed-in person's choice, written here so
  // the first paint is already in it (components/theme-model.ts).
  const theme = await requestTheme();
  const locale = await requestLocale();
  const choice = await requestLocaleChoice();
  const brand = await requestBrand();
  // CloudAgent's words and links (its console settings) go to the browser
  // with the page; foldrun's are fixed in the bundle and add nothing here.
  const words = brand === "cloudagent" ? brandWordsOf(brand) : null;
  return (
    <html
      lang={locale}
      data-brand={brand === "cloudagent" ? brand : undefined}
      data-brand-facts={words ? JSON.stringify(words) : undefined}
      dir={currentDir()}
      data-theme={theme}
      className={`${sans.variable} ${mono.variable} ${persian.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col"><PageLocale locale={locale} choice={choice} {...(brand === "cloudagent" ? { brand, words } : {})}><DirectionProvider dir={currentDir()}><WordsProvider words={kitWords()}>{children}<BusyRetry /></WordsProvider></DirectionProvider></PageLocale></body>
    </html>
  );
}
