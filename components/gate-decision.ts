import { $t } from "@/i18n";

/** Send one gate's decision: null when the gate is closed, else why it was not
 *  decided, for its row to say. A refusal must be seen (a viewer, or the person
 *  who started the run, used to click and see nothing happen). */
export async function sendGateDecision(url: string, organization: string, decision: Record<string, unknown>): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-foldrun-organization": organization },
      body: JSON.stringify(decision),
    });
    // 409 is "already decided" — by the run page, an email link, someone
    // else. Either way the gate is gone, and that is what the banner shows.
    if (res.ok || res.status === 409) return null;
    const body = await res.json().catch(() => null);
    const said = typeof body?.error === "string" ? body.error : body?.error?.message;
    return $t("workspace.live-run.gateNotDecided", { reason: typeof said === "string" && said ? said : String(res.status) });
  } catch (err) {
    return $t("workspace.live-run.gateNotDecided", { reason: err instanceof Error ? err.message : String(err) });
  }
}
