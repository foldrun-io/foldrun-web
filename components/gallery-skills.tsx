// The platform's gallery skills, listed where a team's skills are (owner,
// 4 Dec 2026: the gallery could not be seen from the dashboard). Any agent
// names one in skills: with nothing installed; New → Start from a template
// makes the team's own copy, and this list says whether that copy still
// matches what the platform ships. A plain table, not a ResourceList: two
// searchable lists on one page would share the page's ?q=.

import { $t, localized } from "@/i18n";
import { Tag } from "@foldrun/ui/react/page";
import { DataTable, type DataRow } from "@foldrun/ui/react/table";
import { GALLERY } from "@/platform/gallery";

const ABOUT = localized(() => ({
  "modern-website": $t("components.gallery-skills.about.modern-website"),
  "motion-video": $t("components.gallery-skills.about.motion-video"),
  "cloudhost-deploy": $t("components.gallery-skills.about.cloudhost-deploy"),
  "slides": $t("components.gallery-skills.about.slides"),
  "design": $t("components.gallery-skills.about.design"),
  "whiteboard": $t("components.gallery-skills.about.whiteboard"),
  "xlsx": $t("components.gallery-skills.about.xlsx"),
  "docx": $t("components.gallery-skills.about.docx"),
  "pptx": $t("components.gallery-skills.about.pptx"),
  "pdf": $t("components.gallery-skills.about.pdf"),
  "data-analysis": $t("components.gallery-skills.about.data-analysis"),
  "skill-creator": $t("components.gallery-skills.about.skill-creator"),
  "mcp-builder": $t("components.gallery-skills.about.mcp-builder"),
  "webapp-testing": $t("components.gallery-skills.about.webapp-testing"),
}) as Record<string, string>);

/** A gallery skill's line in the page's language, by its name. */
export const galleryLine = (name: string): string | undefined => ABOUT[name];

/** Each gallery skill's team copy, as the runner would pick it: at the
 *  gallery's own path (the drift says whether it still matches), else a
 *  team skill of the same name the runner can find (a description to pick
 *  it by). The badge and the row's link both come from this one answer. */
export function galleryCopyEntries<T extends { path: string; name: string; description: unknown }>(
  drift: ReadonlyMap<string, { status: "current" | "differs" } | null>,
  team: readonly T[],
): Record<string, { status: "current" | "differs"; entry: T | null } | null> {
  return Object.fromEntries(
    GALLERY.filter((g) => g.kind === "skills").map((g) => {
      const same = drift.get(g.file)?.status;
      if (same) return [g.name, { status: same, entry: team.find((e) => e.path === g.file) ?? null }];
      const named = team.find((e) => e.name === g.name && typeof e.description === "string" && e.description.trim() !== "");
      return [g.name, named ? { status: "differs" as const, entry: named } : null];
    }),
  );
}

export function galleryCopies(
  drift: ReadonlyMap<string, { status: "current" | "differs" } | null>,
  team: readonly { path: string; name: string; description: unknown }[],
): Record<string, "current" | "differs" | null> {
  return Object.fromEntries(Object.entries(galleryCopyEntries(drift, team)).map(([n, c]) => [n, c?.status ?? null]));
}

/** Where a gallery skill's row opens (owner, 12 Dec 2026: everything listed
 *  can be opened): the team's own copy when there is one, else New skill
 *  with this skill as its template — only for someone who may create one. */
export function gallerySkillHrefs(
  copies: Record<string, { entry: { path: string } | null } | null>,
  hrefOf: (path: string) => string,
  newFrom: ((name: string) => string) | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of GALLERY.filter((x) => x.kind === "skills")) {
    const entry = copies[g.name]?.entry;
    if (entry) out[g.name] = hrefOf(entry.path);
    else if (newFrom) out[g.name] = newFrom(g.name);
  }
  return out;
}

export function GallerySkills({ copies, hrefs = {} }: { copies: Record<string, "current" | "differs" | null>; hrefs?: Record<string, string> }) {
  const rows: DataRow[] = GALLERY.filter((g) => g.kind === "skills").map((g) => {
    const copy = copies[g.name] ?? null;
    return {
      key: g.name,
      href: hrefs[g.name],
      cells: [
        <div key="n" className="min-w-0">
          <code className="font-mono text-sm text-fg">{g.name}</code>
          <p className="mt-0.5 text-xs text-fg-muted">{galleryLine(g.name) ?? g.description}</p>
        </div>,
        copy === "current" ? <Tag key="c">{$t("components.gallery-skills.copyCurrent")}</Tag>
        : copy === "differs" ? <Tag key="c">{$t("components.gallery-skills.copyDiffers")}</Tag>
        : <span key="c" className="text-fg-subtle">{$t("components.gallery-skills.asShipped")}</span>,
      ],
    };
  });
  return (
    <section className="mt-10">
      <h2 className="text-base font-semibold text-fg">{$t("components.gallery-skills.title")}</h2>
      <p className="mb-4 mt-1 text-sm text-fg-muted">{$t("components.gallery-skills.blurb")}</p>
      <DataTable columns={[{ label: $t("components.gallery-skills.skill") }, { label: $t("components.gallery-skills.yourCopy"), width: "w-56" }]} rows={rows} />
    </section>
  );
}
