// FOL-660 / FOL-658: a run's estimate is read from foldrun's door, call by
// call, and each step carries its own money. Shaped like cloudhost's build
// run-mx54zaoc-w6y4 (2 Dec 2026): estimated $0.98, its steps' tokens $22.50,
// about $15 of it on the fixer's retries, one of them waiting on a person.
//
//   node --import ./tests/register.mjs --test tests/run-money-honest.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-money-honest-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DEV_NO_AUTH = "1";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
delete process.env.FOLDRUN_DATABASE_URL;

const { NextRequest } = await import("next/server");
const route = (await import("../app/v1/projects/[workspace]/runs/[runId]/route.ts")) as unknown as {
  GET: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string; runId: string }> }) => Promise<Response>;
};
const { appendLedgerFile } = await import("@/platform/ledger");
const usage = await import("@/platform/model-usage");
const { billing } = await import("@/platform/billing");
const { runMeter } = await import("@/lib/store");

const T = "acme", WS = "build";
const ws = path.join(DATA, T, "workspaces", WS);
fs.mkdirSync(path.join(ws, "runs"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const get = async (id: string) =>
  (await route.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${id}`, { headers: { "x-foldrun-organization": T } }), { params: Promise.resolve({ workspace: WS, runId: id }) })).json();

type Try = { cost: number; status?: "completed" | "failed" };
/** A step on foldrun's models: each finished try's cost is on the record
 *  (what the runner reported at the try's end). */
const step = (agent: string, meterId: string, tries: Try[], o: Record<string, unknown> = {}) => ({
  agent, instruction: "", group: 1, optional: false, events: [], result: null, meterId,
  supply: "foldrun", meteredAtDoor: true, status: tries.at(-1)?.status ?? "completed", attempts: tries.length,
  tries: tries.map((t, i) => ({ n: i + 1, status: t.status ?? "completed", costUsd: t.cost, tokens: null, computeSecs: 60, supply: "foldrun", meteredAtDoor: true, startedAt: "", finishedAt: "" })),
  costUsd: tries.reduce((n, t) => n + t.cost, 0), computeSecs: 60 * tries.length,
  ...o,
});

/** The door's rows: one finished call per amount, on the run, by the
 *  step's meter id; `index` is what the lease said then (a splice can move
 *  the step since). */
async function calls(runId: string, meter: string, index: number, amounts: number[], over: Record<string, unknown> = {}): Promise<string[]> {
  const ids: string[] = [];
  for (const usd of amounts) {
    const held = await usage.reserveCall({ tenant: T, kind: "run", runId, step: index, meter, provider: "anthropic", model: "claude-opus-5-5", estimateUsd: usd, priceVersion: 1, margin: 1, ...over }, 0);
    assert.ok(held.ok);
    await usage.closeCall(held.id, { tokens: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, costUsd: usd });
    ids.push(held.id);
  }
  return ids;
}

const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} ≠ ${b}`);

test("a live build: the estimate counts the fixer's try still waiting on a person, every retry and the ui-checkers, from the door", async () => {
  const RUN = "run-live-build";
  // planner, builder (failed), fixer pass 1, verifier (3 tries, a second
  // model's review beside it), fixer pass 2 — try 1 done ($5.30), try 2 in
  // flight: its calls so far ($3.46) are on the door, not on the record —
  // and the verifier's three ui-checker jobs, pushed at the end of the run.
  // A rescue was spliced in after the builder, so every later step sits one
  // index after the one its leases named.
  const rec = {
    id: RUN, flow: "build", status: "running", startedAt: ago(30 * 60_000),
    steps: [
      step("planner", "m-plan", [{ cost: 1.48 }]),
      step("builder", "m-build", [{ cost: 0.92, status: "failed" }], { onFail: "fixer" }),
      step("fixer", "m-fix1", [{ cost: 3.45 }], { rescueOf: "builder" }),
      step("verifier", "m-verify", [{ cost: 0.5, status: "failed" }, { cost: 0.5, status: "failed" }, { cost: 0.59 }], { sideCostUsd: 0.1 }),
      { ...step("fixer", "m-fix2", [{ cost: 5.3, status: "failed" }]), status: "running", attempts: 2 },
      step("ui-checker", "m-ui1", [{ cost: 1.17 }], { subagentOf: "verifier" }),
      step("ui-checker", "m-ui2", [{ cost: 1.17 }], { subagentOf: "verifier" }),
      step("ui-checker", "m-ui3", [{ cost: 1.16 }], { subagentOf: "verifier" }),
    ],
  };
  fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify(rec));
  await calls(RUN, "m-plan", 0, [1.0, 0.48]);
  await calls(RUN, "m-build", 1, [0.92]);
  await calls(RUN, "m-fix1", 2, [2.0, 1.45]);
  await calls(RUN, "m-verify", 2, [0.5, 0.5, 0.59, 0.1]); // the 0.10 is the second model's review: a row of its own
  await calls(RUN, "m-fix2", 3, [5.3, 2.0, 1.46]); // try 1, then try 2's calls before it stopped to ask
  await calls(RUN, "m-ui1", 4, [1.17]);
  await calls(RUN, "m-ui2", 5, [1.17]);
  await calls(RUN, "m-ui3", 6, [1.16]);
  // A call still streaming is not counted: it holds a worst case.
  assert.ok((await usage.reserveCall({ tenant: T, kind: "run", runId: RUN, step: 4, meter: "m-fix2", provider: "anthropic", model: "claude-opus-5-5", estimateUsd: 2, priceVersion: 1, margin: 1 }, 0)).ok);

  // What prod answers today (web 4b88545: estimatedUsd = runSpend): no door
  // token at all, only compute and the second model — the $0.98 shape.
  // platform index.ts runSpend: the run meter at the console's prices plus sideCostUsd.
  const prodFormula = billing().price(runMeter(rec as never), null, null).totalUsd + 0.1;
  near(prodFormula, 0.1, "prod's formula");
  const r = await get(RUN);
  // Every finished call the door metered: 1.48 + 0.92 + 3.45 + 1.69 + 8.76 + 3.50.
  near(r.estimatedUsd, 19.8, "the estimate is the door's, the try in flight and the second model counted once");
  assert.equal(r.chargedUsd, null);
  assert.equal(r.creditsPerUsd, null, "no console rate in this edition: clients show dollars");
  const by = Object.fromEntries(r.agents.map((s: { agent: string; meterId: string; estimatedUsd: number }) => [s.meterId, s.estimatedUsd]));
  near(by["m-fix2"], 8.76, "the fixer's second pass, its try in flight included, by meter though its index moved");
  near(by["m-verify"], 1.69, "the verifier and its second model");
  near(by["m-ui1"] + by["m-ui2"] + by["m-ui3"], 3.5, "the ui-checker jobs");
  near(r.agents.reduce((n: number, s: { estimatedUsd: number }) => n + s.estimatedUsd, 0), r.estimatedUsd, "the agents sum to the run");
  assert.ok(r.agents.every((s: { chargedUsd: unknown }) => s.chargedUsd === null), "nothing charged until it settles");
  assert.equal(r.agents[4].agent, "fixer", "the steps the caller reads are the record's, money merged in");
  assert.equal(r.agents[4].tries.length, 1);
});

test("a settled build: each step's charge is its part of each posted line — wallet and plan credit apart, a waived line nothing — summing to the run's", async () => {
  const RUN = "run-settled-build";
  const rec = {
    id: RUN, flow: "build", status: "failed", startedAt: ago(60 * 60_000), finishedAt: ago(30 * 60_000),
    steps: [
      step("planner", "s-plan", [{ cost: 1.48 }]),
      step("fixer", "s-fix", [{ cost: 5.3, status: "failed" }, { cost: 3.46, status: "failed" }, { cost: 2.14, status: "failed" }, { cost: 0.66, status: "failed" }]),
      step("verifier", "s-verify", [{ cost: 1.59 }]),
    ],
  };
  fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify(rec));
  // One line takes the planner's call (wallet) and two of the fixer's (one
  // the plan covered); a second the rest of the fixer's; the verifier's
  // line was waived.
  const plan = await calls(RUN, "s-plan", 0, [1.48]);
  const fixWallet = await calls(RUN, "s-fix", 1, [5.3]);
  const fixCovered = await calls(RUN, "s-fix", 1, [3.46], { covered: true });
  const fixRest = await calls(RUN, "s-fix", 1, [2.14, 0.66]);
  const verify = await calls(RUN, "s-verify", 2, [1.59]);
  await usage.markSettled([...plan, ...fixWallet, ...fixCovered], "model:k1");
  await usage.markSettled(fixRest, "model:k2");
  await usage.markSettled(verify, "model:k3");
  const split = { modelUsd: 0, computeUsd: 0, networkUsd: 0 };
  appendLedgerFile(T, [
    { t: ago(29 * 60_000), kind: "run", usd: -0.98, runId: RUN },
    { t: ago(25 * 60_000), kind: "adjustment", reason: "usage", usd: -6.78, key: "model:k1", split: { ...split, coveredUsd: 3.46 }, runId: RUN },
    { t: ago(25 * 60_000), kind: "adjustment", reason: "usage", usd: -2.8, key: "model:k2", split, runId: RUN },
    { t: ago(25 * 60_000), kind: "adjustment", reason: "usage", usd: 0, key: "model:k3", split, waived: ["models"], runId: RUN },
  ] as never);
  const r = await get(RUN);
  assert.equal(r.settled, true);
  near(r.chargedUsd, 0.98 + 6.78 + 3.46 + 2.8, "the run's charge: its line, its calls' lines and the plan's part");
  const [p, f, v] = r.agents as { chargedUsd: number; estimatedUsd: number }[];
  // The run line (compute, $0.98) goes by the steps' weights; with no
  // billing here every step weighs nothing on it, so it is tied to no step.
  near(p.chargedUsd, 1.48, "the planner's call from line 1's wallet part");
  near(f.chargedUsd, 5.3 + 3.46 + 2.8, "the fixer's four tries: line 1's wallet and plan parts, all of line 2");
  near(v.chargedUsd, 0, "a waived line charges its step nothing");
  near(f.estimatedUsd, 11.56, "the fixer's estimate is every try's calls");
  near(p.chargedUsd + f.chargedUsd + v.chargedUsd, r.chargedUsd - 0.98, "the steps sum to the charge, less what is tied to no step");
});

test("rows from before the door named the step: the run's estimate still holds them, no step takes them", async () => {
  const RUN = "run-legacy";
  const rec = { id: RUN, flow: "f", status: "running", startedAt: ago(60_000), steps: [step("a", "l-a", [{ cost: 0.2 }])] };
  fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify(rec));
  const held = await usage.reserveCall({ tenant: T, kind: "run", runId: RUN, step: 0, provider: "anthropic", model: "m", estimateUsd: 0.5, priceVersion: 1, margin: 1 }, 0);
  assert.ok(held.ok);
  await usage.closeCall(held.id, { tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.5 });
  const r = await get(RUN);
  near(r.estimatedUsd, 0.5, "the door's row, not the record's $0.20");
  near(r.agents[0].estimatedUsd, 0.2, "an unnamed row ties to no step: the step shows what it reported");
});

test("the door's rows are used only with the full record they were read for, never a summary of the same run (Codex)", async () => {
  const { runCharges } = await import("@/server/run-charges");
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", "run-live-build.json"), "utf8"));
  const charges = await runCharges(T, { calls: [rec] });
  near(charges.estimate(rec), 19.8, "the record it was read for");
  const summary = { ...rec, steps: rec.steps.map((s: Record<string, unknown>) => ({ agent: s.agent, status: s.status, costUsd: s.costUsd, group: 1, events: [] })) };
  assert.ok(charges.estimate(summary) < 19.8 - 1e-6 || charges.estimate(summary) > 19.8 + 1e-6, "a summary takes its own figures, rows never added to a meter that may hold the same tokens");
  assert.equal(charges.callsOf(summary), undefined);
});

test("Codex r3: a retry's calls add to the earlier try's, a row keeps the margin it was held at, and the steps never sum past the run", async () => {
  const RUN = "run-codex-r3";
  const rec = {
    id: RUN, flow: "f", status: "running", startedAt: ago(60_000),
    steps: [
      // Try 1 reported $5; try 2 has made $3 of calls and not reported yet.
      { ...step("fixer", "c-fix", [{ cost: 5, status: "failed" }]), status: "running", attempts: 2 },
      // Reported $12 (the runner's repricing); the door held its call at $10, margin 1 (a plan's).
      step("writer", "c-write", [{ cost: 12 }]),
      step("a", "c-a", [{ cost: 0 }]),
      step("b", "c-b", [{ cost: 0 }]),
    ],
  };
  fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify(rec));
  await calls(RUN, "c-fix", 0, [5, 3]);
  await calls(RUN, "c-write", 1, [10], { covered: true });
  await calls(RUN, "c-a", 2, [0.000001], { margin: 1.5 });
  await calls(RUN, "c-b", 3, [0.000001], { margin: 1.5 });
  const r = await get(RUN);
  near(r.agents[0].estimatedUsd, 8, "both tries' calls, not the larger of report and rows");
  near(r.agents[1].estimatedUsd, 10, "the row's own charge, not the report repriced");
  const sum = r.agents.reduce((n: number, s: { estimatedUsd: number }) => n + Math.round(s.estimatedUsd * 1e6), 0);
  assert.equal(sum, Math.round(r.estimatedUsd * 1e6), "steps sum to the run in whole micro-dollars");
});

test("Codex r3: with the door's rows unreadable, a settled run's usage lines go to no step; only its own line is split", async () => {
  const { runCharges, stepMoneyOf } = await import("@/server/run-charges");
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", "run-settled-build.json"), "utf8"));
  const charges = await runCharges(T);
  const steps = stepMoneyOf(rec, charges);
  assert.ok(steps.every((s) => s.chargedUsd === 0), "no step is given another step's call charge as final");
});
