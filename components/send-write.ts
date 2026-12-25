import { $t } from "@/i18n";

/**
 * Send a write whose answer nobody reads, and say why when it did not happen:
 * null when it was done, else the server's own reason, or that the server
 * could not be reached. A button that ignored the answer looked as if it had
 * worked (a run that was never stopped, 25 Dec 2026).
 */
export async function sendWrite(url: string, init: RequestInit): Promise<string | null> {
  try {
    const res = await fetch(url, init);
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    if (typeof body?.error === "string") return body.error;
    const message = (body?.error as { message?: unknown } | undefined)?.message;
    return typeof message === "string" ? message : $t("components.send-write.refused", { status: res.status });
  } catch {
    return $t("components.send-write.unreachable");
  }
}
