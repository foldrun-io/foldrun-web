"use client";

// Whether runs can start on this account at all, from the layout (it already
// shows the banner), so a refused start can offer the button that fixes it.

import { createContext, useContext, type ReactNode } from "react";
import type { RunSupply } from "./refusal-model";

const RunSupplyContext = createContext<RunSupply>(null);

export function RunSupplyProvider({ supply, children }: { supply: RunSupply; children: ReactNode }) {
  return <RunSupplyContext.Provider value={supply}>{children}</RunSupplyContext.Provider>;
}

export function useRunSupply(): RunSupply {
  return useContext(RunSupplyContext);
}
