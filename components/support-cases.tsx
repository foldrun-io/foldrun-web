"use client";

// The parts of a support case a person acts on (Help → Support): open one, answer, close it with "was it solved?", open
// it again. The pages (app/dashboard/help/cases) read; these call /v1/support-cases.

import { $t } from "@/i18n";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Paperclip, Plus, X } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { useFilePicker } from "@foldrun/ui/react/file-button";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { Callout, Card, Field } from "@foldrun/ui/react/page";
import { Segmented } from "@foldrun/ui/react/segmented";
import { Select } from "@foldrun/ui/react/select";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@foldrun/ui/react/dialog";
import { CASE_CATEGORY_LABEL, CASE_SEVERITY_LABEL, labelOf } from "@/components/value-labels";

export type CaseLimits = { files: number; fileBytes: number; subject: number; body: number; types: string[] };

const base64 = async (f: File) => {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
/** A file's type as the browser knows it, or by its ending: some systems name none for a log, or their own for a CSV. */
const BY_ENDING: Record<string, string> = { txt: "text/plain", log: "text/plain", md: "text/plain", csv: "text/csv", json: "application/json" };
const typeOf = (f: File, types: string[]) => (types.includes(f.type) ? f.type : BY_ENDING[f.name.split(".").at(-1)?.toLowerCase() ?? ""] ?? f.type);
const filesBody = (files: File[], types: string[]) => Promise.all(files.map(async (f) => ({ name: f.name, type: typeOf(f, types), data: await base64(f) })));

/** One call at a time, with what the server said when it refused. */
function useSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One message, one key: sent again after a lost answer it is written (and mailed) once; with a word changed it is another.
  const last = useRef<{ what: string; key: string } | null>(null);
  const send = async <T,>(tenant: string, path: string, body: () => Promise<unknown> | unknown): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      const json = JSON.stringify(await body()), what = `${path}\n${json}`;
      if (last.current?.what !== what) last.current = { what, key: crypto.randomUUID() };
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": last.current.key }, body: json });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      last.current = null;
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}

/** Up to three files; what cannot go is said when it is picked, not after the message was sent. */
export function CaseFiles({ files, onFiles, limits }: { files: File[]; onFiles: (f: File[]) => void; limits: CaseLimits }) {
  const [wrong, setWrong] = useState<string | null>(null);
  const picker = useFilePicker({
    accept: [...limits.types, ".log", ".md"].join(","),
    multiple: true,
    onFiles: (picked) => {
      const all = [...files, ...picked], bad = picked.find((f) => !limits.types.includes(typeOf(f, limits.types))), big = picked.find((f) => f.size > limits.fileBytes);
      if (bad) setWrong($t("help.cases.fileType", { name: bad.name }));
      else if (big) setWrong($t("help.cases.fileBig", { name: big.name, mb: limits.fileBytes / 1024 / 1024 }));
      else if (all.length > limits.files) setWrong($t("help.cases.fileMany", { n: limits.files }));
      else {
        setWrong(null);
        onFiles(all);
      }
    },
  });
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium text-fg">{$t("help.cases.files")}</p>
      <div className="flex flex-wrap items-center gap-2">
        {files.map((f, i) => (
          <span key={`${f.name}-${i}`} className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-md border border-line px-2 text-[13px] text-fg-secondary">
            <Paperclip className="size-3.5 shrink-0" aria-hidden />
            <bdi className="truncate">{f.name}</bdi>
            <button type="button" onClick={() => onFiles(files.filter((_, n) => n !== i))} aria-label={$t("help.cases.removeFile", { name: f.name })} className="rounded p-0.5 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        ))}
        {files.length < limits.files && (
          <Button type="button" variant="secondary" size="sm" onClick={picker.open}>
            <Paperclip className="size-3.5" aria-hidden /> {$t("help.cases.addFile")}
          </Button>
        )}
        {picker.input}
      </div>
      <p className={wrong ? "text-xs text-danger" : "text-xs text-fg-muted"} role={wrong ? "alert" : undefined}>
        {wrong ?? $t("help.cases.filesHint", { n: limits.files, mb: limits.fileBytes / 1024 / 1024 })}
      </p>
    </div>
  );
}

export function NewCaseButton({ tenant, limits, categories, severities }: { tenant: string; limits: CaseLimits; categories: string[]; severities: string[] }) {
  const router = useRouter();
  const { busy, error, setError, send } = useSend();
  const blank = { subject: "", category: "", severity: "normal", body: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(blank);
  const [files, setFiles] = useState<File[]>([]);
  const ready = v.subject.trim().length >= 3 && v.category !== "" && v.body.trim() !== "";
  const submit = async () => {
    const made = await send<{ case: { id: string } }>(tenant, "/v1/support-cases", async () => ({ ...v, files: await filesBody(files, limits.types) }));
    if (!made) return;
    setOpen(false);
    setV(blank);
    setFiles([]);
    router.push(`/dashboard/help/cases/${made.case.id}${tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}`);
  };
  return (
    <>
      <Button variant="primary" onClick={() => { setError(null); setOpen(true); }}>
        <Plus className="size-4" aria-hidden /> {$t("help.cases.new")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{$t("help.cases.new")}</DialogTitle>
            <DialogDescription>{$t("help.cases.newLine")}</DialogDescription>
          </DialogHeader>
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void submit(); }}>
            <DialogBody className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={$t("help.cases.category")}>
                  <Select value={v.category || undefined} placeholder={$t("help.cases.choose")} onValueChange={(category) => setV({ ...v, category })} aria-label={$t("help.cases.category")}>
                    {categories.map((c) => <option key={c} value={c}>{labelOf(CASE_CATEGORY_LABEL, c)}</option>)}
                  </Select>
                </Field>
                <Field label={$t("help.cases.severity")}>
                  <Select value={v.severity} onValueChange={(severity) => setV({ ...v, severity })} aria-label={$t("help.cases.severity")}>
                    {severities.map((s) => <option key={s} value={s}>{labelOf(CASE_SEVERITY_LABEL, s)}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label={$t("help.cases.subject")} hint={$t("help.cases.subjectHint")}>
                <Input value={v.subject} maxLength={limits.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} dir="auto" />
              </Field>
              <Field label={$t("help.cases.message")} hint={$t("help.cases.messageHint")}>
                <Textarea value={v.body} maxLength={limits.body} rows={6} onChange={(e) => setV({ ...v, body: e.target.value })} dir="auto" />
              </Field>
              <CaseFiles files={files} onFiles={setFiles} limits={limits} />
              {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>{$t("help.cases.cancel")}</Button>
              <Button type="submit" variant="primary" disabled={!ready || busy}>{busy ? $t("help.cases.sending") : $t("help.cases.send")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function CaseReply({ tenant, id, closed, limits }: { tenant: string; id: string; closed: boolean; limits: CaseLimits }) {
  const router = useRouter();
  const { busy, error, send } = useSend();
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const submit = async () => {
    if (!(await send(tenant, `/v1/support-cases/${id}/messages`, async () => ({ body, files: await filesBody(files, limits.types) })))) return;
    setBody("");
    setFiles([]);
    router.refresh();
  };
  return (
    <Card className="p-4">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (body.trim() && !busy) void submit(); }}>
        <Field label={$t("help.cases.answer")} hint={closed ? $t("help.cases.answerReopens") : undefined}>
          <Textarea value={body} maxLength={limits.body} rows={4} onChange={(e) => setBody(e.target.value)} dir="auto" />
        </Field>
        <CaseFiles files={files} onFiles={setFiles} limits={limits} />
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!body.trim() || busy}>{busy ? $t("help.cases.sending") : $t("help.cases.send")}</Button>
        </div>
      </form>
    </Card>
  );
}

/** Close, asking whether it was solved; or open it again. */
export function CaseState({ tenant, id, closed }: { tenant: string; id: string; closed: boolean }) {
  const router = useRouter();
  const { busy, error, setError, send } = useSend();
  const [open, setOpen] = useState(false);
  const [solved, setSolved] = useState("");
  const go = async (what: "close" | "reopen") => {
    if (!(await send(tenant, `/v1/support-cases/${id}/${what}`, () => (what === "close" && solved ? { solved: solved === "yes" } : {})))) return;
    setOpen(false);
    router.refresh();
  };
  return (
    <>
      <Button variant="secondary" onClick={() => { setError(null); setSolved(""); setOpen(true); }}>{closed ? $t("help.cases.reopen") : $t("help.cases.close")}</Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{closed ? $t("help.cases.reopenTitle") : $t("help.cases.closeTitle")}</DialogTitle>
            <DialogDescription>{closed ? $t("help.cases.reopenLine") : $t("help.cases.closeLine")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {!closed && (
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-fg">{$t("help.cases.wasSolved")}</p>
                <Segmented label={$t("help.cases.wasSolved")} value={solved} onChange={setSolved} role="radiogroup" items={[{ key: "yes", label: $t("help.cases.solvedYes") }, { key: "no", label: $t("help.cases.solvedNo") }]} />
              </div>
            )}
            {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>{$t("help.cases.cancel")}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void go(closed ? "reopen" : "close")}>{closed ? $t("help.cases.reopen") : $t("help.cases.close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
