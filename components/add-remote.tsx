"use client";

// Remote agents' add (owner, 11 Dec 2026: every page that holds things has
// one). An outside A2A agent lives in one agent's `remotes:`, so the dialog
// asks which agent, then the remote's name, card URL and optional secret,
// and PATCHes that agent's file ({ remote }): only its remotes: line
// changes, checked as a run reads it. Hidden for a viewer.

import { $t } from "@/i18n";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Input, labelClass } from "@foldrun/ui/react/input";
import { useVocabulary } from "@/components/smart-textarea";
import { CompletingInput } from "@foldrun/ui/react/completing-input";
import { Select } from "@foldrun/ui/react/select";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@foldrun/ui/react/dialog";
import { useCan } from "@/components/role";

export function AddRemoteButton({ tenant, agents }: { tenant: string; agents: { project: string; agent: string }[] }) {
  const router = useRouter();
  const mayWrite = useCan("project:write");
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState(agents[0] ? `${agents[0].project}/${agents[0].agent}` : "");
  const [name, setName] = useState("");
  const [card, setCard] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const multiProject = useMemo(() => new Set(agents.map((a) => a.project)).size > 1, [agents]);
  const vocab = useVocabulary(open && mayWrite ? target.split("/")[0] : undefined, tenant);
  if (!mayWrite) return null;

  const save = async () => {
    const [project, agent] = target.split("/");
    if (!project || !agent) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/v1/projects/${encodeURIComponent(project)}/agents/${encodeURIComponent(agent)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ remote: { action: "add", name: name.trim(), card: card.trim(), ...(secret.trim() ? { secret: secret.trim() } : {}) } }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      setOpen(false);
      setName("");
      setCard("");
      setSecret("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        {$t("components.add-remote.add")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{$t("components.add-remote.title")}</DialogTitle>
            <DialogDescription>{$t("components.add-remote.line")}</DialogDescription>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <DialogBody className="space-y-4">
              {agents.length === 0 ? (
                <p className="text-sm text-fg-muted">{$t("components.add-remote.noAgents")}</p>
              ) : (
                <>
                  <label className="block space-y-1.5">
                    <span className={labelClass}>{$t("components.add-remote.agent")}</span>
                    <Select className="w-full" searchable value={target} onValueChange={setTarget} aria-label={$t("components.add-remote.agent")}>
                      {agents.map((a) => (
                        <option key={`${a.project}/${a.agent}`} value={`${a.project}/${a.agent}`}>
                          {multiProject ? `${a.project} · ${a.agent}` : a.agent}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label className="block space-y-1.5">
                    <span className={labelClass}>{$t("components.add-remote.name")}</span>
                    <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="invoice-checker" className="w-full font-mono" required />
                  </label>
                  <label className="block space-y-1.5">
                    <span className={labelClass}>{$t("components.add-remote.card")}</span>
                    <Input value={card} onChange={(e) => setCard(e.target.value)} placeholder="https://agents.example.com/.well-known/agent-card.json" className="w-full font-mono" type="url" required />
                  </label>
                  <label className="block space-y-1.5">
                    <span className={labelClass}>{$t("components.add-remote.secret")}</span>
                    <CompletingInput source={vocab.secrets.map(label => ({ label }))} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="INVOICE_AGENT_TOKEN" className="w-full font-mono" />
                    <span className="block text-xs text-fg-muted">{$t("components.add-remote.secretHint")}</span>
                  </label>
                </>
              )}
              {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
                {$t("components.add-remote.cancel")}
              </Button>
              <Button type="submit" disabled={busy || !agents.length || !name.trim() || !card.trim()}>
                {$t("components.add-remote.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
