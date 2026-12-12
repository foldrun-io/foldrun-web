// A gallery skill's row on Building blocks → Skills opens something (owner,
// 12 Dec 2026): the team's own copy when there is one, else New skill with
// that skill as the template.
import test from "node:test";
import assert from "node:assert/strict";
import { gallerySkillHrefs } from "../components/gallery-skills.tsx";
import { GALLERY } from "@/platform/gallery";

const skills = GALLERY.filter((g) => g.kind === "skills").map((g) => g.name);

test("every gallery skill row has somewhere to go; a team copy wins over a new one", () => {
  const hrefs = gallerySkillHrefs([{ name: skills[0]!, href: "/mine" }], (n) => `/new?template=${n}`);
  assert.deepEqual(Object.keys(hrefs).sort(), [...skills].sort());
  assert.equal(hrefs[skills[0]!], "/mine", "the team's copy opens");
  for (const n of skills.slice(1)) assert.equal(hrefs[n], `/new?template=${n}`, "the others start a copy from the gallery");
});
