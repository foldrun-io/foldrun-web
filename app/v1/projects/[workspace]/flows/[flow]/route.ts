import { withSourceLock } from "@/lib/source-lock";
import { timezoneProblem } from "@/lib/clock";
import { atConflict, publicBody } from "@/server/public-names";
import { FLOW_RETRY_SETTINGS_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";
// PATCH a flow's arrangement — what the drag-and-drop board on the flows page
// posts. The body is the new grouping, as indices into the flow's parsed
// steps: [[0], [1, 2], [3]] means "step 0, then 1 and 2 in parallel, then 3".
//
// Nothing but the step numbers changes on disk, so a rearrangement is a clean
// one-line-per-step diff in git.

import { NextRequest } from "next/server";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { can } from "@/platform/permissions";
import { ApiError, errorResponse, requirePermission, actorOf, refuse, refuseWith } from "@/server/api";
import { cronCanFire, parseCron } from "@/platform/scheduler";
import {
  workspaceDir,
  parseFlow,
  parseProjectFlow,
  reorderFlowSteps,
  setFlowTrigger,
  updateFlowStep,
  updateFlowStepInstruction,
  assertSafeName,
  writeWorkspaceFile,
} from "@/lib/store";
import { mirrorOn } from "@/lib/mirror-base";
import { flushRevisions } from "@/lib/workspace-revisions";
import { applyPatternEdit, setStepOptions, type PatternEdit } from "@/lib/flow-patterns";
import { configMatter } from "@/lib/matter";
import { patchFrontmatter } from "@/lib/agents-md";
import { computePatch } from "@/server/defaults-patch";
import { approveMovedA2a, moveSetup } from "@/platform/project-move-setup";
import { a2aPatch } from "@/components/a2a-model";
import { jsonObject } from "@/server/body";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, auditPolicyEvents } from "@/server/workspace-policy";

/** A plain JSON object — what an edit, a trigger or step options must be. */
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const REVISION_PUBLISH_WAIT_MS = 3_000;

/** Write a flow file the way /source does: through writeWorkspaceFile, so
 *  the change is on the workspace's revision log with who made it. A
 *  flow-board edit used to be a bare fs write that history never saw. */
async function saveFlow(req: NextRequest, tenant: string, workspace: string, file: string, content: string, message: string, publication?: { flow: string; enabled: boolean }) {
  const rel = path.relative(workspaceDir(tenant, workspace), file).split(path.sep).join("/");
  // `a2a:` — publishing to outside agents — is an admin's, here as on every
  // other door into the file (server/workspace-policy.ts).
  const { actor } = await requirePermission(req, "project:write");
  const by = await actorOf(req);
  const policyEvents = await withSourceLock(tenant, workspace, async () => {
    await assertPlanLimitsOnWrite(tenant, workspace, [{ path: rel, content }], "merge");
    const events = assertMayChangeWorkspacePolicy(actor, tenant, workspace, [{ path: rel, content }], "merge");
    const reviewing = publication && moveSetup(tenant, workspace);
    if (reviewing && !can(actor.role, "project:manage")) throw new ApiError("Publishing a moved flow requires a project admin.", 403);
    const saved = writeWorkspaceFile(tenant, workspace, rel, content, { by, message });
    if (reviewing && publication) {
      approveMovedA2a(tenant, workspace, publication.flow, publication.enabled ? createHash("sha256").update(saved).digest("hex") : null);
    }
    return events;
  });
  await auditPolicyEvents(policyEvents, actor.name, tenant);
  if (!mirrorOn()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      flushRevisions({ tenant, workspace }).then(({ pending }) => pending > 0),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), REVISION_PUBLISH_WAIT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function flowFile(tenant: string, workspace: string, flow: string) {
  assertSafeName(flow, "flow");
  const dir = path.join(workspaceDir(tenant, workspace), "flows");
  if (!fs.existsSync(dir)) return null;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".md"))) {
    const full = path.join(dir, file);
    if (file === `${flow}.md` || parseFlow(file, fs.readFileSync(full, "utf8")).name === flow) {
      return full;
    }
  }
  return null;
}

// Adding and removing a step are PATCH { edit: { op: "insert" | "remove" } }
// — the older POST and DELETE went on 5 Nov 2026 (FOL-75: one mechanism per
// action; sunset the same day, owner's call).

/** Whether the file reads `expect`: the text itself, or its sha256 (what
 *  GET …/source answers, and what the CLI sends). */
const readsAs = (text: string, expect: string) =>
  text === expect || createHash("sha256").update(text, "utf8").digest("hex") === expect;
// PATCH shapes: { groups } rearranges steps (the board), { trigger }
// rewrites how the flow starts (the trigger picker), { step, options }
// rewrites one step's options (the step editor), { edit } is one canvas
// gesture — a pattern block dropped (core flow-patterns.ts), { edits } is
// several applied in order as ONE write (delete a selection), and
// { restore, expect } puts back a whole earlier text (the canvas's undo) —
// only while the file still reads `expect`, so an undo never steps over
// someone else's edit. One verb because all of them are "change this
// flow's shape". Every write answers with `before` and `text`, the file
// either side of it: what the canvas's undo keeps. Every shape takes
// `expect` (the text, or its sha256) and is refused with 409 when the file
// no longer reads it — the canvas and the CLI send it.
/** The most edits one PATCH applies — the canvas sends one per selected step. */
const MAX_EDITS = 200;

/** The edits whose `at` is a place to put new lines (`{ rail | column }`),
 *  not the index of a line: every other edit that carries `at` or `step`
 *  names one line by its index (options, approve, remove, duplicate,
 *  optional, instruction, and whatever core adds next — Codex r5). */
const PLACED_OPS = new Set(["insert", "paste", "router"]);

/** A PATCH body in the names the rewrite takes: `at` (the index of a line in
 *  the parsed flow, the API's name since 2026-12-14) becomes `step`; a body
 *  that still says `step` is read as it always was. Both may come (the
 *  dashboard sends both while a deploy rolls): `at` wins, as atOf reads it
 *  everywhere, and an `at` and `step` that disagree are refused. In an
 *  edit, `at` is the index for every op but those that place new lines —
 *  insert and paste keep their `at: { rail | column }`. */
function atAsStep(body: Record<string, unknown>): Record<string, unknown> {
  const edit = (e: unknown): unknown => {
    if (!isObject(e) || PLACED_OPS.has(e.op as string) || e.at === undefined) return e;
    const conflict = atConflict(e);
    if (conflict) throw new ApiError(conflict, 400);
    const { at, ...rest } = e;
    return { ...rest, step: at };
  };
  const out: Record<string, unknown> = { ...body };
  const conflict = atConflict(out);
  if (conflict) throw new ApiError(conflict, 400);
  if (out.at !== undefined) out.step = out.at;
  delete out.at;
  if (out.edit !== undefined) out.edit = edit(out.edit);
  if (Array.isArray(out.edits)) out.edits = out.edits.map(edit);
  return out;
}

function removedOptionsError(options: unknown): string | null {
  if (!isObject(options)) return null;
  const key = ["model", "effort"].find(k => Object.hasOwn(options, k) && options[k] !== null);
  return key ? `${key}: on a flow line was removed (16 Dec 2026): set it on the agent, or in the flow's top; a ${key === "model" ? "bigger model" : "different effort"} on a retry is retry: {times, ${key}}` : null;
}

/** What is wrong with a PATCH body's field types, or null. Only the fields
 *  given are checked; which shape applies is decided after. */
function patchShapeError(body: Record<string, unknown>): string | null {
  if (body.edit !== undefined && !isObject(body.edit)) return "edit must be an object";
  if (body.edits !== undefined) {
    if (!Array.isArray(body.edits)) return "edits must be an array of edits";
    if (body.edits.some((e) => !isObject(e))) return "each of edits must be an object";
  }
  if (body.trigger !== undefined && body.trigger !== null) {
    if (!isObject(body.trigger)) return "trigger must be an object";
    for (const k of ["trigger", "schedule", "timezone"]) {
      const v = body.trigger[k];
      if (v !== undefined && typeof v !== "string") return `trigger.${k} must be a string`;
    }
  }
  if (body.options !== undefined && body.options !== null && !isObject(body.options)) return "options must be an object";
  for (const edit of [body.edit, ...(Array.isArray(body.edits) ? body.edits : [])]) {
    if (!isObject(edit) || edit.op !== "options") continue;
    const removed = removedOptionsError(edit.set);
    if (removed) return removed;
  }
  const removed = removedOptionsError(body.options);
  if (removed) return removed;
  if (body.a2a !== undefined && body.a2a !== null && !isObject(body.a2a)) return "a2a must be an object or null";
  if (body.instruction !== undefined && typeof body.instruction !== "string") return "instruction must be a string";
  if (body.groups !== undefined && (!Array.isArray(body.groups) || body.groups.some((g) => !Array.isArray(g) || g.some((i) => typeof i !== "number")))) {
    return "groups must be arrays of numbers in the flow";
  }
  return null;
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; flow: string }> },
) {
  try {
    const { workspace, flow } = await ctx.params;
    const tenant = (await requirePermission(req, "project:write")).tenant;
    // An object, or 400; and each shape's fields are checked for type before
    // use (30 Oct 2026) — `edits: [null]` or a numeric `trigger.schedule`
    // used to throw a TypeError deep in the rewrite and answer 500.
    const body = atAsStep((await jsonObject(req, { optional: true })) as Record<string, unknown>) as {
      groups?: number[][];
      trigger?: { trigger?: string; schedule?: string; timezone?: string };
      step?: number;
      options?: Record<string, string | number | null>;
      instruction?: string;
      edit?: PatternEdit;
      edits?: PatternEdit[];
      restore?: string;
      expect?: string;
      compute?: Record<string, unknown> | null;
      a2a?: Record<string, unknown> | null;
    };

    const shapeError = patchShapeError(body);
    if (shapeError) return refuse(shapeError, 400);

    const file = flowFile(tenant, workspace, flow);
    if (!file) return refuse("flow not found", 404);
    const before = fs.readFileSync(file, "utf8");
    const save = async (text: string, message: string, publication?: { flow: string; enabled: boolean }) => {
      const queued = await saveFlow(req, tenant, workspace, file, text, message, publication);
      return versionedJson(req, publicBody(req, { ok: true, queued, flow: parseProjectFlow(tenant, workspace, path.basename(file), text), before, text }));
    };
    // `expect` on any shape: the text the caller's step indices were read
    // from, or its sha256. A stale canvas, or a CLI that waited at y/N while
    // someone else edited, would otherwise hit whichever step has that index
    // now; refused with 409 and the current text instead.
    if (typeof body.expect === "string" && !readsAs(before, body.expect)) {
      return refuseWith(`${flow} changed since it was loaded — reload to see the change, then try again`, 409, { text: before });
    }

    if (typeof body.restore === "string") {
      if (typeof body.expect !== "string") return refuse("restore needs { expect } — the text you last saw", 400);
      return await save(body.restore, "flow edit undone on the canvas");
    }

    if (Array.isArray(body.edits) && body.edits.length) {
      // Bounded (30 Oct 2026): each edit re-parses the whole file on the
      // event loop, and only the body cap limited how many came — 100k of
      // them pinned the pod before the oversized result was refused. The
      // canvas sends one per selected step; no flow has this many.
      if (body.edits.length > MAX_EDITS) {
        return refuse(`at most ${MAX_EDITS} edits in one request — got ${body.edits.length}`, 400);
      }
      let rewritten = before;
      for (const e of body.edits) rewritten = applyPatternEdit(rewritten, e);
      return await save(rewritten, "flow edited on the canvas");
    }

    if (body.edit && typeof body.edit === "object") {
      const rewritten = applyPatternEdit(before, body.edit);
      return await save(rewritten, "flow edited on the canvas");
    }

    // { compute } — the run's pool (27 Oct 2026): what one run's steps may
    // hold together, merged over what the flow says (computePatch), so a
    // client that sends only vcpu keeps memory and disk.
    if ("compute" in body) {
      let current: unknown;
      try {
        current = (configMatter(before).data ?? {}).compute;
      } catch {
        current = undefined;
      }
      const c = computePatch(body.compute, current);
      if ("error" in c) return refuse(c.error, 400);
      const rewritten = patchFrontmatter(before, { compute: c.value });
      return await save(rewritten, "flow compute: set");
    }

    // { a2a } — publishing over A2A (1 Nov 2026): merged over the flow's
    // `a2a:` (a2aPatch — a key sent replaces, null removes, the rest is
    // kept), so `{ a2a: { publish: false } }` unpublishes and keeps the
    // card's words. An admin's: saveFlow's policy check refuses an editor.
    if ("a2a" in body) {
      let current: unknown;
      try {
        current = (configMatter(before).data ?? {}).a2a;
      } catch {
        current = undefined;
      }
      const a = a2aPatch(body.a2a, current);
      if ("error" in a) return refuse(a.error, 400);
      const rewritten = patchFrontmatter(before, { a2a: a.value });
      return await save(rewritten, a.value === null ? "flow a2a: removed" : a.value.publish === true ? "flow published over A2A" : "flow a2a: set, not published", { flow, enabled: a.value?.publish === true });
    }

    if (body.trigger) {
      // The scheduler's parser is the authority on what will actually fire —
      // and a cron it reads that names no real date (30 February) is refused
      // too (30 Oct 2026): `foldrun check` only warns about one in a file,
      // but a schedule set here would silently never run.
      const cron = body.trigger.trigger === "schedule" ? parseCron((body.trigger.schedule ?? "").trim()) : null;
      if (body.trigger.trigger === "schedule" && (!cron || !cronCanFire(cron))) {
        throw new ApiError(`"${body.trigger.schedule ?? ""}" is not a cron expression the scheduler can fire`, 400);
      }
      const timezone = body.trigger.timezone?.trim();
      if (body.trigger.trigger === "schedule") {
        const problem = timezoneProblem(timezone);
        if (problem) throw new ApiError(problem, 400);
      }
      const rewritten = setFlowTrigger(before, {
        trigger: (body.trigger.trigger ?? "manual") as "manual" | "schedule" | "webhook",
        schedule: body.trigger.schedule,
        // setFlowTrigger writes a YAML scalar. Quote offsets such as -0530
        // so the YAML reader preserves the timezone as a string.
        timezone: timezone ? JSON.stringify(timezone) : undefined,
      });
      return await save(rewritten, "flow edited from the dashboard");
    }

    // { step, instruction } — flow-local text, so it edits the flow file and
    // nothing the agent owns.
    if (typeof body.step === "number" && typeof body.instruction === "string") {
      const rewritten = updateFlowStepInstruction(
        before,
        body.step,
        body.instruction,
      );
      return await save(rewritten, "flow edited from the dashboard");
    }
    if (typeof body.step === "number" && body.options) {
      const { model, effort, ...options } = body.options;
      let rewritten = before;
      if (model === null || effort === null) {
        rewritten = setStepOptions(before, body.step, {
          ...(model === null ? { model } : {}),
          ...(effort === null ? { effort } : {}),
        });
      }
      if (Object.keys(options).length || (model !== null && effort !== null)) {
        rewritten = updateFlowStep(rewritten, body.step, options, {
          legacyRetryCount: pinnedBefore(req, FLOW_RETRY_SETTINGS_VERSION),
        });
      }
      return await save(rewritten, "flow edited from the dashboard");
    }

    if (!Array.isArray(body.groups) || body.groups.some((g) => !Array.isArray(g))) {
      return refuse("expected { groups }, { trigger }, { at, options }, { at, instruction }, { edit }, { edits }, { compute }, { a2a } or { restore, expect }", 400);
    }

    const rewritten = reorderFlowSteps(before, body.groups);
    return await save(rewritten, "flow edited from the dashboard");
  } catch (err) {
    return errorResponse(err);
  }
}
