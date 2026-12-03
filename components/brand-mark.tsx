// The mark of the brand this page shows: foldrun's folder, or CloudAgent's
// `/●` on CloudAgent's hosts (owner LOCK, 4 Dec 2026). CloudAgent's drawing is
// its brand kit's (~/cloudagent.ir/brand, `brand_gen.py`), in the text
// colour, so it is black on light and white on dark like foldrun's.
// Server-safe; in the browser the brand is the document's own.

import { currentBrand } from "@/i18n";
import { FoldrunMark } from "@foldrun/ui/react/mark";
import { cn } from "@foldrun/ui/react/cn";

export function CloudAgentMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="currentColor" className={cn("shrink-0 text-fg", className)} aria-hidden>
      <path d="M24.731 16.835A4.5 4.5 0 0 1 33.188 19.914L23.269 47.165A4.5 4.5 0 0 1 14.812 44.086Z" />
      <circle cx="44.5" cy="32" r="6.5" />
    </svg>
  );
}

export function BrandMark({ size = 20, on = "paper", className }: { size?: number; on?: "paper" | "surface"; className?: string }) {
  return currentBrand() === "cloudagent" ? <CloudAgentMark size={size} className={className} /> : <FoldrunMark size={size} on={on} className={className} />;
}
