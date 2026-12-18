import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { approvalDraft } from "../components/flow-approvers.ts";
import { readFront } from "../components/asset-fields.ts";

test("the first approver follows the existing YAML mapping indentation", () => {
  const raw = "\uFEFF---\r\n  trigger: manual\r\n  # keep this\r\n---\r\n1. [[writer]]\r\n";
  const draft = approvalDraft(raw)!;
  assert.deepEqual(draft.values, []);
  const edited = draft.set(["ana@example.com"]);
  assert.equal(edited, raw.replace("  # keep this\r\n", '  # keep this\r\n  approvers: ["ana@example.com"]\r\n'));
  assert.deepEqual(readFront(edited).data, { trigger: "manual", approvers: ["ana@example.com"] });
  assert.equal(approvalDraft(edited)?.set([]), raw);
});

test("a flow-style mapping stays editable in the source editor", () => {
  assert.equal(approvalDraft("---\n{trigger: manual}\n---\n1. [[writer]]"), null);
});

test("Text mode renders selected approver addresses through Email", () => {
  const editor = readFileSync(new URL("../app/dashboard/[workspace]/flows/flow-text.tsx", import.meta.url), "utf8");
  assert.match(editor, /chipLabel=\{name => <Email value=\{name\} \/>\}/);
});
