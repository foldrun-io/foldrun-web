import type { LiveControl, LiveEvent, LiveFrame, LiveInput, LiveInputResponse, LiveStatus } from "@/platform/live-control-contract";
export type Size = LiveFrame["viewport"];
export type LivePage = LiveFrame;
export type Control = LiveStatus;
export type Input = LiveEvent;

type Operation<T extends LiveControl> = T extends { action: "release" }
  ? Required<Pick<T, "action" | "mode">> : Pick<T, "action">;
export type Change = Operation<LiveControl>;
type Batch = { control: Control; frameId: string; pageEpoch: number; events: Input[]; failed: () => void };
type Refusal = { type: "error"; error: { type: string; message: string; reason?: string } } | { error: string; reason?: string };

export function liveClient(project: string, runId: string, sessionId: string, generation: number, clientId: string) {
  const base = `/v1/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(runId)}/live`;
  const binding = { sessionId, generation, clientId };
  async function request(url: string, method: "GET" | "POST", body?: LiveControl | LiveInput): Promise<Control> {
    const action = body && "action" in body ? body.action : undefined;
    const json = body && JSON.stringify(body);
    if (json && new TextEncoder().encode(json).length > 16384) throw Error();
    const headers = new Headers();
    if (json) headers.set("Content-Type", "application/json");
    // Renew is a heartbeat. Input is sequenced and must never enter a replay cache.
    if (action === "take" || action === "release") headers.set("Idempotency-Key", crypto.randomUUID());
    const response = await fetch(url, { cache: "no-store", redirect: "error", headers,
      method, body: json, signal: AbortSignal.timeout(action === "take" ? 12000 : 4000) });
    const result: { control: Control } | LiveInputResponse | Refusal = await response.json();
    if ("error" in result || !response.ok) {
      const detail = "error" in result ? result.error : response.statusText;
      const { type, message, reason } = typeof detail === "string"
        ? { type: undefined, message: detail, reason: "reason" in result ? result.reason : undefined } : detail;
      const retryAfter = response.headers.get("Retry-After");
      const retryAfterMs = retryAfter && !/^\d+$/.test(retryAfter)
        ? Math.max(0, Date.parse(retryAfter) - Date.now()) : Number(retryAfter) * 1000;
      throw Object.assign(Error(message), { type, reason, status: response.status, retryAfter, retryAfterMs });
    }
    // A count alone doesn't identify the acknowledged sequence. Check it on GET.
    if (body && "events" in body) {
      if (!("input" in result) || !result.input.batchId || result.input.status !== "queued" || result.input.accepted !== body.events.length) throw Error();
      return status();
    }
    if (!("control" in result)) throw Error();
    const { control } = result;
    if (control.sessionId !== sessionId || control.generation !== generation ||
        ![control.creditsPerSec, control.remainingSec, control.maxAdditionalCredits].every(Number.isFinite)) throw Error();
    return control;
  }
  const status = () => request(`${base}/control?sessionId=${encodeURIComponent(sessionId)}&generation=${generation}&clientId=${encodeURIComponent(clientId)}`, "GET");
  async function change(c: Control, operation: Change) {
    const url = `${base}/control`, target = { ...binding, epoch: c.epoch };
    if (operation.action === "take") return request(url, "POST", { ...target, action: "take", acknowledged: true });
    if (!c.controlId) throw Error();
    const body: LiveControl = { ...target, ...operation, controlId: c.controlId };
    if (operation.action !== "release") return request(url, "POST", body);
    releasing = c.epoch;
    try {
      if (operation.mode === "handback" && sending && !await sending) throw Object.assign(Error("outcome_unknown"), { reason: "outcome_unknown" });
      return await request(url, "POST", body);
    } finally { releasing = undefined; }
  }

  // One drain per viewer, even across surface teardown. Never replay an uncertain POST.
  const queue: Batch[] = [];
  let epoch = -1, next = 1, queued = 0;
  let sending: Promise<boolean> | undefined, releasing: number | undefined;
  async function drain() {
    while (queue.length) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const { control: c, pageEpoch, frameId, events, failed } = queue.shift()!;
      queued -= events.length;
      if (epoch !== c.epoch) { epoch = c.epoch; next = c.nextSeq ?? 1; }
      try {
        if (!c.controlId) throw Error();
        const firstSeq = next;
        next += events.length;
        let ack = await request(`${base}/input`, "POST", { ...binding, controlId: c.controlId, epoch, pageEpoch, frameId, firstSeq, events });
        for (let i = 0; ack.outcome === "pending" && i < 10; i++) {
          await new Promise(resolve => setTimeout(resolve, 200));
          ack = await status();
          if (!ack.mine || ack.epoch !== epoch) throw Error();
        }
        if (!ack.mine || ack.epoch !== epoch || ack.outcome !== "applied" || ack.lastAck !== next - 1) throw Error();
      } catch {
        epoch = -1;
        queue.length = queued = 0;
        failed();
        return false;
      }
    }
    return true;
  }
  function enqueue(control: Control, { pageEpoch, frameId }: LivePage, event: Input, failed: () => void) {
    if (releasing === control.epoch) return;
    // Leave room to release holds even if ordinary input filled the queue.
    const release = (event.type === "pointer" || event.type === "key") && event.action === "up";
    if (queued >= 32 && !release) { failed(); return; }
    let batch = queue.at(-1);
    if (!batch || batch.events.length === 32 || batch.frameId !== frameId || batch.pageEpoch !== pageEpoch || batch.control.epoch !== control.epoch) {
      batch = { control, pageEpoch, frameId, events: [], failed };
      queue.push(batch);
    }
    const last = batch.events.at(-1);
    if (event.type === "pointer" && event.action === "move" && last?.type === "pointer" && last.action === "move") {
      batch.events.pop();
      queued--;
    }
    batch.events.push(event);
    queued++;
    if (!sending) sending = drain().finally(() => { sending = undefined; });
  }
  async function handback(question: string) {
    const res = await fetch(base.slice(0, -5) + "/answer", { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ question, handback: true }), signal: AbortSignal.timeout(6000) });
    if (!res.ok) {
      const result = await res.json().catch(() => ({}));
      throw Object.assign(Error(), { reason: result.error?.reason ?? result.reason });
    }
  }
  return { status, change, enqueue, handback };
}
