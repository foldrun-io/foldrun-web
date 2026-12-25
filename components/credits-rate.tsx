"use client";

// The console's credits-per-dollar for the controls a page draws in the
// browser, handed down once by the dashboard's layout. Amounts are read and
// typed in credits; the API and the files keep dollars. No rate (an install
// without billing): dollars, as before.

import { createContext, useContext, type ReactNode } from "react";

const RateContext = createContext<number | null>(null);

export function CreditsRateProvider({ rate, children }: { rate: number | null; children: ReactNode }) {
  return <RateContext.Provider value={rate}>{children}</RateContext.Provider>;
}

export const useCreditsRate = (): number | null => useContext(RateContext);
