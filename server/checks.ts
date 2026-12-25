// The platform's check of one deployed workspace — one place, so the Checks
// page (through GET …/check) and the editor cannot disagree about a finding.
//
// The files alone do not say everything a rule needs: which tools act
// outside the workspace (a library tool may be `outward: true`) and the
// account's `network:` level above the workspace's. Both are resolved here,
// the way a run resolves them.

import fs from "node:fs";
import path from "node:path";
import { workspaceDir, isEditablePath } from "@/lib/store";
import { SUBAGENT_IMPORT_DIRS } from "@/lib/kinds";
import { publicProjectPath } from "@/lib/project-inventory";
import { statPlain, UnsafeFileError } from "@/lib/safe-open";
import { deployIssues, isSourcePath } from "@/lib/deploy";
import { checkProjectFiles, checkTree, checkWorkspace } from "@/lib/workspace-check";
import { ruleForWhere, type ScanFinding } from "@/lib/scan";

/** One finding about a file being saved, as the save route answers it. */
export interface SaveIssue {
  /** "info": a note, as the Checks page shows it (a field nothing reads). */
  level: "error" | "warn" | "info";
  rule: string;
  where: string;
  message: string;
}

/** A failed lookup leaves a target possible only when it could not be inspected. */
function possiblyPresent(lookup: () => boolean): boolean {
  try {
    return lookup();
  } catch (err) {
    return !(err instanceof UnsafeFileError) &&
      !["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes((err as NodeJS.ErrnoException).code ?? "");
  }
}

/**
 * FOL-57: the checks a deploy runs, on the workspace as it would be with
 * `content` at `rel`, for that file only. Errors are what a deploy would
 * refuse; a dashboard save used to write them straight into the live
 * workspace, where the next run (or the next deploy) tripped on them.
 * Other files' findings are not this save's business.
 */
export function saveCheck(tenant: string, workspace: string, raw: string, content: string): SaveIssue[] {
  // The spelling the writer stores (`./flows/x.md` is flows/x.md), so the
  // file checked is the file written (Codex review).
  const rel = path.posix.normalize(raw.replaceAll("\\", "/")).replace(/^(\.\/)+/, "");
  // A path the writer will refuse has nothing to check: staging it for the
  // checks failed on a NUL or a long name with a 500, before the writer's own
  // 400 could say what was wrong.
  if (!isSourcePath(rel) || !isEditablePath(rel)) return [];
  const dir = workspaceDir(tenant, workspace);
  const checked = checkTree(dir);
  const tree = checked.files.filter(f => f.path !== rel);
  tree.push({ path: rel, content });
  const skipped = checked.coverage.skipped.filter(f => f.path !== rel);
  const wasSkipped = skipped.length < checked.coverage.skipped.length;
  const isNew = !checked.physicalPaths.has(rel) && !wasSkipped;
  const total = checked.coverage.total + Number(isNew);
  checked.paths.add(rel);
  const skippedPaths = new Set(skipped.map(f => f.path));
  let omittedFlow: boolean | undefined;
  function couldHideTarget(name: string, subflow: boolean): boolean {
    const candidates = subflow ? [`flows/${name}.md`] : [
      `agents/${name}/agent.md`, ...SUBAGENT_IMPORT_DIRS.map(d => `${d}/${name}.md`),
    ];
    for (const candidate of candidates) {
      for (let p = candidate; ; p = path.posix.dirname(p)) {
        if (skippedPaths.has(p)) return true;
        if (p === ".") break;
      }
    }
    // The inventory limit counts omissions without recording their paths.
    if (!checked.coverage.skippedCount) return false;
    if (subflow) {
      // An omitted flow may declare this name regardless of its filename.
      const flows = path.join(dir, "flows");
      return omittedFlow ??= possiblyPresent(() => fs.lstatSync(flows).isDirectory() &&
        fs.readdirSync(flows, { withFileTypes: true }).some(entry => {
          const file = `flows/${entry.name}`;
          return entry.isFile() && file.endsWith(".md") && publicProjectPath(file, isSourcePath) &&
            !checked.paths.has(file) && !skippedPaths.has(file);
        }));
    }
    return candidates.some(p => possiblyPresent(() => statPlain(path.join(dir, p), { root: dir, noParentLinks: true }).isFile()));
  }
  const issues = checkProjectFiles(tenant, workspace, tree, checked.paths)
    .filter((f) => f.file === rel)
    .map((f): SaveIssue => {
      const where = `${f.file}${f.line ? `:${f.line}` : ""}`;
      const reference = f.rule === "flow/config" && /^(\[\[(flow:)?([a-z0-9-]+)\]\]) does not exist in this deploy$/.exec(f.message);
      if (reference && couldHideTarget(reference[3], !!reference[2])) return { level: "warn", rule: f.rule, where, message: `Could not verify ${reference[1]} with an incomplete inventory` };
      return { level: f.level, rule: f.rule, where, message: f.message };
    });
  const unread = skipped.length + (checked.coverage.skippedCount ?? 0);
  if (unread) issues.push({ level: "warn", rule: "check/coverage", where: rel, message: `Checked ${total - unread} of ${total} project files` });
  return issues;
}

/** The Checks page's, the API's and the daily rescan's one answer (core workspace-check.ts). */
export function workspaceCheck(tenant: string, workspace: string, tree?: ReturnType<typeof checkTree>): ScanFinding[] {
  return checkWorkspace(tenant, workspace, tree);
}

/** Deploy refusals apply even when a check finding is ignored. Keep their original file and line. */
export function editorIssues(tenant: string, workspace: string, selected: string) {
  const tree = checkTree(workspaceDir(tenant, workspace));
  const refusals = isSourcePath(selected)
    ? deployIssues(tree.files.filter(f => isSourcePath(f.path)), { inventory: tree.paths })
      .filter(i => i.where === selected || i.where.replace(/:\d+$/, "") === selected)
      .map(i => ({ where: i.where, message: `${i.message} [${ruleForWhere(i.where)}]` }))
    : [];
  const scanned = workspaceCheck(tenant, workspace, tree)
    .filter(f => f.file === selected && f.level !== "info" && !(f.level === "error" && f.rule === ruleForWhere(selected)))
    .map(f => ({ where: `${f.file}${f.line ? `:${f.line}` : ""}`, message: `${f.message} [${f.rule}]` }));
  return [...refusals, ...scanned];
}
