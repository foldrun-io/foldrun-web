import { versionedJson } from "@/server/api-version";
import { withSourceLock } from "@/lib/source-lock";
// Import a skill: the HTTP half of core skill-import.ts (plan: foldrun-infra
// docs/skill-import-plan.md). Two doors answer the same way:
//
//   POST /v1/projects/<ws>/import?kind=skill   into the project's skills/
//   POST /v1/organization/skills/import               into the account's library/skills/
//
// The body is the .skill or .zip. `?dryRun=1` reviews it and answers the
// plan (findings, conversion, files, digest, planDigest) and writes nothing.
// Without it, it installs — only with `expect=<digest>` from the dry run, and
// `expectPlan=<planDigest>` when it overwrites a folder that holds files.
// `as=<name>` renames, `overwrite=1` replaces files, `from=claude|codex|plain`
// says where it came from. Never deletes. One revision; an audit event
// `skill.import`.
//
// Errors: 400 { code: "bad-archive" } (the upload is not one skill), 409
// { code: "stale" } (what would be written is not what was reviewed) or
// { code: "clash" } (the name is taken), 422 { code: "blocked", findings }.

import type { NextRequest } from "next/server";
import {
  readSkillArchive,
  reviewSkill,
  planSkillImport,
  applySkillImport,
  type SkillFinding,
  type SkillImportWhere,
  type SkillReview,
  type SkillSourceKind,
} from "@/lib/skill-import";
import { requireAttachmentVersion } from "./source-file.ts";
import { PackageError } from "@/lib/package";
import { flushRevisions } from "@/lib/workspace-revisions";
import { listRevisions } from "@/lib/history";
import { audit } from "@/server/audit";
import { refuse, refuseWith, reportError } from "@/server/api";
import { API_BODY_LIMIT_BYTES } from "@/server/body-limit";

/** The most an upload may be: what any /v1 body may be (the proxy refuses
 *  more before a route runs, server/body-limit.ts). */
export const SKILL_IMPORT_MAX_BODY = API_BODY_LIMIT_BYTES;

const SOURCES: readonly SkillSourceKind[] = ["claude", "codex", "plain"];
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DIGEST = /^[0-9a-f]{64}$/;

/** What 409s mean: the upload, the conversion or the folder changed since
 *  the dry run (do it again), as against a name that is taken (rename). */
const STALE = /digest differs|changed since the plan|no plan was given|changed while|appeared while|reviewed for the/;

/** The dry run's answer. */
export interface SkillDryRun {
  kind: "skill";
  dryRun: true;
  name: string;
  originalName: string;
  source: SkillSourceKind;
  target: "project" | "library";
  workspace?: string;
  dir: string;
  findings: SkillFinding[];
  conversion: { file: string; change: string; reason: string }[];
  files: { path: string; bytes: number }[];
  left: string[];
  digest: string;
  planDigest: string;
  plan: { add: string[]; overwrite: string[]; unchanged: string[]; keep: string[] };
  clash: null | { folder: boolean; otherSkill: string | null };
  blocking: boolean;
  installable: boolean;
  refusal: string | null;
}

/**
 * One import, after the route has checked who may write where. `actor` is
 * who the revision, the record and the audit event name.
 */
export async function importSkill(req: NextRequest, tenant: string, actor: string, where: SkillImportWhere): Promise<Response> {
  const q = req.nextUrl.searchParams;
  const flag = (k: string) => q.get(k) === "1" || q.get(k) === "true";
  const as = q.get("as") ?? undefined;
  const from = q.get("from") ?? undefined;
  const expect = q.get("expect") ?? undefined;
  const expectPlan = q.get("expectPlan") ?? undefined;
  const overwrite = flag("overwrite");
  if (as !== undefined && (as.length > 64 || !NAME.test(as))) {
    return refuseWith(`"${as.slice(0, 80)}" is not a skill name — lowercase letters, digits and dashes, at most 64`, 400, { code: "bad-name" });
  }
  if (from !== undefined && !SOURCES.includes(from as SkillSourceKind)) {
    return refuseWith(`from is one of ${SOURCES.join(", ")}`, 400, { code: "bad-request" });
  }
  if (expect !== undefined && !DIGEST.test(expect)) return refuseWith("expect is the digest the dry run answered", 400, { code: "bad-request" });
  if (expectPlan !== undefined && !DIGEST.test(expectPlan)) return refuseWith("expectPlan is the planDigest the dry run answered", 400, { code: "bad-request" });

  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length > SKILL_IMPORT_MAX_BODY) return refuse(`the skill is larger than ${SKILL_IMPORT_MAX_BODY / 1024 / 1024} MB`, 413);
  if (bytes.length === 0) return refuseWith("send the .skill or .zip as the request body", 400, { code: "bad-archive" });

  const target = "workspace" in where ? "project" : "library";
  let review: SkillReview;
  try {
    review = reviewSkill(readSkillArchive(bytes), { target, ...(as ? { as } : {}), ...(from ? { from: from as SkillSourceKind } : {}) });
  } catch (err) {
    if (err instanceof PackageError && err.status === 400) return refuseWith(err.message, 400, { code: "bad-archive" });
    return failed(err);
  }

  if (review.files.some((f) => f.encoding !== undefined)) requireAttachmentVersion(req);

  try {
    if (flag("dryRun")) {
      const plan = planSkillImport(tenant, where, review, { overwrite });
      const answer: SkillDryRun = {
        kind: "skill",
        dryRun: true,
        name: plan.name,
        originalName: plan.originalName,
        source: plan.source,
        target: plan.target,
        ...(plan.workspace ? { workspace: plan.workspace } : {}),
        dir: plan.dir,
        findings: plan.findings,
        conversion: plan.conversion,
        files: review.files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content, f.encoding ?? "utf8") })),
        left: plan.left,
        digest: plan.digest,
        planDigest: plan.planDigest,
        plan: { add: plan.added, overwrite: plan.overwritten, unchanged: plan.unchanged, keep: plan.kept },
        clash: plan.clash,
        blocking: plan.blocked,
        installable: plan.installable,
        refusal: plan.refusal,
      };
      return versionedJson(req, answer);
    }

    if (!expect) return refuseWith("install with expect=<digest> from the dry run (dryRun=1) — what you reviewed is what is written", 400, { code: "bad-request" });
    const started = new Date().toISOString();
    const result = await withSourceLock(tenant, "workspace" in where ? where.workspace : "@library", async () =>
      applySkillImport(tenant, where, review, { expect, ...(expectPlan ? { expectPlan } : {}), overwrite, by: actor }));
    const subject = "workspace" in where ? where.workspace : "library";
    await audit("skill.import", {
      actor,
      tenant,
      subject,
      detail: {
        target,
        ...("workspace" in where ? { workspace: where.workspace } : {}),
        name: result.name,
        source: result.source,
        written: result.written.length,
        overwritten: overwrite ? result.overwritten.length : 0,
        accepted: result.record.accepted.length,
        digest: result.digest,
      },
    });
    // Committed as a revision before the answer (when revisions are on), as
    // the package import does; the id History knows it by (the library's
    // history is the scope "@library", its paths relative to library/), or
    // null while it cannot be told.
    let revision = result.revision;
    if (revision) {
      const scope = "workspace" in where ? where.workspace : "@library";
      const paths = result.written.map((p) => `skills/${result.name}/${p}`);
      const flushed = await flushRevisions({ tenant, workspace: scope });
      // Matched by its message too: a script only made executable is written
      // but not in the revision (its text is the same).
      revision = await importRevision(tenant, scope, revision, paths, actor, started, flushed.pending, `import skill ${result.name} from ${result.source === "plain" ? "file" : result.source}`);
    }
    return versionedJson(req, {
      ok: true,
      kind: "skill",
      name: result.name,
      source: result.source,
      target: result.target,
      ...(result.workspace ? { workspace: result.workspace } : {}),
      dir: result.dir,
      written: result.written,
      digest: result.digest,
      revision,
      accepted: result.record.accepted,
    });
  } catch (err) {
    if (err instanceof PackageError && err.status === 422) {
      // The findings the refusal stands on, from a fresh plan: the same the
      // dry run shows (a plan writes nothing).
      let findings: SkillFinding[] = review.findings.filter((f) => f.level === "block");
      try {
        findings = planSkillImport(tenant, where, review, { overwrite }).findings.filter((f) => f.level === "block");
      } catch {
        // the review's own are enough
      }
      return refuseWith(err.message, 422, { code: "blocked", findings });
    }
    if (err instanceof PackageError && err.status === 409) {
      return refuseWith(err.message, 409, { code: STALE.test(err.message) ? "stale" : "clash" });
    }
    return failed(err);
  }
}

function failed(err: unknown): Response {
  // A write that failed is the server's fault; its message names data paths
  // (30 Oct 2026): logged, and the caller hears only what reportError lets through.
  if (err instanceof PackageError && err.status >= 500 && err.cause !== undefined) {
    // Core says which files it could not put back (paths inside the skill's
    // folder): said, so nobody takes a half-written folder for an untouched one.
    const left = /could not be put back: (.*?) — /.exec(err.message)?.[1];
    const why = reportError(err.cause).message;
    return refuse(left ? `the import could not be written, and these files could not be put back: ${left} — ${why}` : `the import could not be written, and nothing was kept: ${why}`, err.status);
  }
  if (err instanceof PackageError) return refuse(err.message, err.status);
  throw err;
}

/** The id History knows an import by. Where the history is this disk's,
 *  that is the id the writer made; where it is the revision store's, the store
 *  names a revision when it is published (a pod on its own disk keeps no
 *  history of its own, FOL-126) — so it is the published revision by this
 *  actor, since the import started, that changed every file it wrote. Null
 *  when that cannot be told: still queued, or not found (never the newest
 *  revision of someone else's — Codex review, 13 Nov 2026). */
export async function importRevision(tenant: string, workspace: string, local: string, written: string[], by: string | undefined, since: string, pending: number, message?: string): Promise<string | null> {
  const rows = await listRevisions(tenant, workspace, { limit: 20 });
  if (rows.some((r) => r.id === local)) return local;
  if (pending > 0) return null;
  const mine = rows.filter((r) => r.at >= since && (!by || r.by === by));
  if (message === undefined) {
    const hit = mine.find((r) => written.every((p) => r.paths.includes(p)));
    return hit?.id ?? null;
  }
  // A skill import's row says its message and touches only files it wrote
  // (a script only made executable is written but not in it). One such row
  // is this import's; two (the same skill imported twice at once) cannot be
  // told apart, so none is named.
  const ours = new Set(written);
  const said = mine.filter((r) => r.message === message && r.paths.length > 0 && r.paths.every((p) => ours.has(p)));
  return said.length === 1 ? said[0]!.id : null;
}
