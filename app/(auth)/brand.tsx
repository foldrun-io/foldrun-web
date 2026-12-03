// The way in: one centred card with the mark, a title and a line, the form,
// and a quiet line under the card. Since 12 Nov 2026 it is the kit's
// (@foldrun/ui/react/auth-card), so the operator console's sign-in draws the
// same one; every sign-in page here still imports it from this file, which
// gives it the brand of the host (foldrun, or CloudAgent on its hosts).
import type { ComponentProps } from "react";
import { AuthCard as KitAuthCard, Brand as KitBrand } from "@foldrun/ui/react/auth-card";
import { brandName, currentBrand } from "@/i18n";
import { CloudAgentMark } from "@/components/brand-mark";

/** On foldrun's hosts nothing is passed, so the card is exactly the kit's. */
function own(): { name?: string; mark?: React.ReactNode } {
  return currentBrand() === "cloudagent" ? { name: brandName(), mark: <CloudAgentMark size={22} /> } : {};
}

export function AuthCard(props: ComponentProps<typeof KitAuthCard>) {
  return <KitAuthCard {...own()} {...props} />;
}

export function Brand(props: ComponentProps<typeof KitBrand>) {
  return <KitBrand {...own()} {...props} />;
}
