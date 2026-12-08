// The sign-in pages: the language is decided per request. The theme and
// language switches sit under each page's card (app/(auth)/brand.tsx →
// components/auth-switches.tsx), as on cloudhost (FOL-765).
import { requestLocale } from "@/server/locale";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  await requestLocale();
  return <>{children}</>;
}
