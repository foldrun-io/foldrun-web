// A gallery skill's row on Building blocks → Skills opens something (owner,
// 12 Dec 2026): the team's own copy when there is one, else New skill with
// that skill as the template, for someone who may create one. The row's
// link and its badge come from the same copy.
import test from "node:test";
import assert from "node:assert/strict";
import { galleryCopyEntries, gallerySkillHrefs } from "../components/gallery-skills.tsx";
import { GALLERY } from "@/platform/gallery";

const skills = GALLERY.filter((g) => g.kind === "skills");
const [first, second] = skills;

test("a copy at the gallery's own path is opened, even renamed; a same-name copy only when the runner could pick it", () => {
  const drift = new Map([[first!.file, { status: "differs" as const }]]);
  const team = [
    { path: first!.file, name: "renamed-by-the-team", description: "x" },
    { path: "skills/other/SKILL.md", name: second!.name, description: "" },
  ];
  const copies = galleryCopyEntries(drift, team);
  assert.equal(copies[first!.name]?.entry?.path, first!.file, "renamed in its frontmatter, still its copy");
  assert.equal(copies[second!.name], null, "no description: the runner would not pick it, so it is not the copy");
  const hrefs = gallerySkillHrefs(copies, (p) => `/open?${p}`, (n) => `/new?template=${n}`);
  assert.equal(hrefs[first!.name], `/open?${first!.file}`);
  assert.equal(hrefs[second!.name], `/new?template=${second!.name}`);
  assert.equal(Object.keys(hrefs).length, skills.length, "every row goes somewhere");
});

test("for someone who may not create a skill, only rows with a copy link anywhere", () => {
  const hrefs = gallerySkillHrefs(galleryCopyEntries(new Map(), []), (p) => p, null);
  assert.deepEqual(hrefs, {});
});
