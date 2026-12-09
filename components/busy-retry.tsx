"use client";

// Installs the patient fetch (busy-retry-model.ts) once for the whole
// dashboard, so the 99 places that call /v1 with fetch() wait and try again
// by themselves when the door says "busy", and says so while it waits.

import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import { fetchPatient, isOwnApi, resendable } from "./busy-retry-model";

export function BusyRetry() {
  const [seconds, setSeconds] = useState<number | null>(null);
  useEffect(() => {
    const original = window.fetch;
    // Requests waiting now: each counted once however often it is turned
    // away, and only one that waited is taken off (FOL-477 review).
    let waiting = 0;
    window.fetch = (input, init) => {
      if (!isOwnApi(input, window.location.origin) || !resendable(input, init)) return original.call(window, input, init);
      let counted = false;
      return fetchPatient(
        (i, n) => original.call(window, i, n),
        input,
        init,
        (s) => {
          if (s !== null && !counted) waiting += 1;
          if (s === null && counted) waiting -= 1;
          counted = s !== null;
          setSeconds(s !== null ? s : waiting > 0 ? 1 : null);
        },
      );
    };
    return () => {
      window.fetch = original;
    };
  }, []);
  if (seconds === null) return null;
  return (
    <div role="status" className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 shadow dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      {$t("components.busy-retry.foldrunIsBusyTryingAgain")}
    </div>
  );
}
