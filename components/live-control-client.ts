// Dashboard wire types while the control API and dashboard ship separately.
export type Size = { width: number; height: number };
export type LivePage = {
  sessionId: string; generation: number; pageEpoch: number; frameId: string;
  viewport: Size; contentRect: Size & { x: number; y: number };
};
export type Control = {
  sessionId: string; generation: number; epoch: number; state: "idle" | "busy" | "claiming" | "held" | "releasing" | "closed";
  mine: boolean; controlId?: string; lastAck?: number; nextSeq?: number; outcome?: "pending" | "applied" | "outcome_unknown";
  expiresAt?: string; deadline?: string; remainingSec: number; creditsPerSec: number; maxAdditionalCredits: number;
  warning: string; renewMs: number;
};
export type Input =
  | { type: "pointer"; action: "move" | "down" | "up"; x: number; y: number; button?: "left" | "middle" | "right" }
  | { type: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "key"; action: "down" | "up"; key: string; code?: string; modifiers?: number }
  | { type: "text"; text: string };

export type Change = { action: "take" } | { action: "renew" } | { action: "release"; mode: "handback" | "discard" };
type Batch = { control: Control; frameId: string; pageEpoch: number; events: Input[]; failed: () => void };
type Refusal = { type: "error"; error: { type: string; message: string; reason?: string } };

export function liveClient(project: string, runId: string, sessionId: string, generation: number, clientId: string) {
  const base = `/v1/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(runId)}/live`;
  async function request(url: string, method: "GET" | "POST", body?: Record<string, unknown>): Promise<Control> {
    const json = body && JSON.stringify({ sessionId, generation, clientId, ...body });
    if (json && new TextEncoder().encode(json).length > 16384) throw Error();
    const headers = new Headers();
    if (json) headers.set("Content-Type", "application/json");
    else headers.set("X-Foldrun-Live-Client", clientId);
    // Renew is a heartbeat. Input is sequenced and must never enter a replay cache.
    if (body?.action === "take" || body?.action === "release") headers.set("Idempotency-Key", crypto.randomUUID());
    const response = await fetch(url, { cache: "no-store", redirect: "error", headers,
      method, body: json, signal: AbortSignal.timeout(body?.action === "take" ? 12000 : 4000) });
    const result: { control: Control } | { applied: number } | Refusal = await response.json();
    if ("error" in result && result.type === "error") {
      const { type, message, reason } = result.error;
      const retryAfterMs = Number(response.headers.get("Retry-After")) * 1000;
      throw Object.assign(Error(message), { type, reason, status: response.status, retryAfterMs });
    }
    if (!response.ok) throw Error();
    // A count alone doesn't identify the acknowledged sequence. Check it on GET.
    if ("applied" in result && Array.isArray(body?.events) && result.applied === body.events.length) return status();
    if (!("control" in result)) throw Error();
    const { control } = result;
    if (control.sessionId !== sessionId || control.generation !== generation ||
        ![control.creditsPerSec, control.remainingSec, control.maxAdditionalCredits].every(Number.isFinite)) throw Error();
    return control;
  }
  const status = () => request(`${base}/control?sessionId=${encodeURIComponent(sessionId)}&generation=${generation}`, "GET");
  const change = (c: Control, operation: Change) => request(`${base}/control`, "POST", {
    ...operation, epoch: c.epoch, ...(operation.action === "take" ? { acknowledged: true } : { controlId: c.controlId }),
  });

  // One drain per viewer, even across surface teardown. Never replay an uncertain POST.
  const queue: Batch[] = [];
  let epoch = -1, next = 1, sending = false, queued = 0;
  async function drain() {
    sending = true;
    while (queue.length) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const { control: c, pageEpoch, frameId, events, failed } = queue.shift()!;
      queued -= events.length;
      if (epoch !== c.epoch) { epoch = c.epoch; next = c.nextSeq ?? 1; }
      try {
        const firstSeq = next;
        next += events.length;
        let ack = await request(`${base}/input`, "POST", { controlId: c.controlId, epoch, pageEpoch, frameId, firstSeq, events });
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
      }
    }
    sending = false;
  }
  function enqueue(control: Control, { pageEpoch, frameId }: LivePage, event: Input, failed: () => void) {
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
    if (!sending) void drain();
  }
  return { status, change, enqueue };
}
