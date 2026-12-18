"use client";

// The shared session's controls (FOL-550): an editor's box to take the next
// turn (POST …/shared-agent), stop the running one (POST …/shared-agent/stop),
// and download the shared code. Viewers only read the history above. A turn
// sent while another runs waits for it (FOL-690); the stream above shows it.

import { $el, $rich, $t } from "@/i18n";
import { useState } from "react";
import { WithEmails } from "@/components/email";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Textarea } from "@foldrun/ui/react/input";
import { Toast } from "@foldrun/ui/react/toast";

export function SharedAgentComposer({ workspace, tenant, editor, canStop, busyBy, download }: { workspace: string; tenant: string; editor: boolean; canStop: boolean; busyBy: string | null; download: string | null }) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const answered = async (r: Response) => {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new Error(j.error ?? $t("components.shared-agent-composer.failed", { status: String(r.status) }));
    return j;
  };
  const headers = (request: string) => ({ "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": request });
  const send = async () => {
    if (!prompt.trim()) return;
    setSending(true);
    try {
      const request = crypto.randomUUID();
      await answered(await fetch(`/v1/projects/${encodeURIComponent(workspace)}/shared-agent`, { method: "POST", headers: headers(request), body: JSON.stringify({ prompt, request }) }));
      setPrompt("");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };
  const stop = async () => {
    setSending(true);
    try {
      await answered(await fetch(`/v1/projects/${encodeURIComponent(workspace)}/shared-agent/stop`, { method: "POST", headers: headers(crypto.randomUUID()), body: "{}" }));
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="mt-4 space-y-2">
      {editor && (
        <>
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            maxLength={20000}
            placeholder={$t("components.shared-agent-composer.placeholder")}
            aria-label={$t("components.shared-agent-composer.placeholder")}
            disabled={sending}
          />
          {busyBy && <p className="text-xs text-fg-muted">{$rich("components.shared-agent-composer.waitsFor", { who: $el(<WithEmails text={busyBy} />) })}</p>}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {editor && (
          <Button size="sm" disabled={sending || !prompt.trim()} onClick={send}>
            {$t("components.shared-agent-composer.send")}
          </Button>
        )}
        {canStop && (
          <Button size="sm" variant="secondary" disabled={sending} onClick={stop}>
            {$t("components.shared-agent-composer.stop")}
          </Button>
        )}
        {download && (
          <a href={download} className={buttonVariants({ variant: "ghost", size: "sm" })} download>
            {$t("components.shared-agent-composer.download")}
          </a>
        )}
      </div>
      {!editor && <p className="text-xs text-fg-muted">{$t("components.shared-agent-composer.readOnly")}</p>}
      {toast && <Toast onDone={() => setToast(null)}>{toast}</Toast>}
    </div>
  );
}
