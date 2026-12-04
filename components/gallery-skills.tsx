// The platform's gallery skills, listed where a team's skills are (owner,
// 4 Dec 2026: the gallery could not be seen from the dashboard). Any agent
// names one in skills: with nothing installed; New → Start from a template
// makes the team's own copy, and this list says whether that copy still
// matches what the platform ships.

import { $t } from "@/i18n";
import { Sparkles } from "lucide-react";
import { Tag } from "@foldrun/ui/react/page";
import { ResourceList, type Row } from "@foldrun/ui/react/list";
import { GALLERY, galleryDrift } from "@/platform/gallery";

export function GallerySkills({ read }: { read: (rel: string) => string | null }) {
  const rows: Row[] = GALLERY.filter((g) => g.kind === "skills").map((g) => {
    const copy = galleryDrift(g.file, read, "skills")?.status ?? null;
    return {
      key: g.name,
      search: `${g.name} ${g.title} ${g.description}`,
      icon: <Sparkles />,
      name: <code className="font-mono text-sm">{g.name}</code>,
      sub: g.description,
      cells: {
        copy:
          copy === "current" ? <Tag>{$t("components.gallery-skills.copyCurrent")}</Tag>
          : copy === "differs" ? <Tag>{$t("components.gallery-skills.copyDiffers")}</Tag>
          : <span className="text-fg-subtle">{$t("components.gallery-skills.asShipped")}</span>,
      },
    };
  });
  return (
    <section className="mt-10">
      <h2 className="text-base font-semibold text-fg">{$t("components.gallery-skills.title")}</h2>
      <p className="mb-4 mt-1 text-sm text-fg-muted">{$t("components.gallery-skills.blurb")}</p>
      <ResourceList
        id="gallery-skills"
        search={$t("components.gallery-skills.search")}
        nameHeader={$t("components.gallery-skills.skill")}
        columns={[{ key: "copy", header: $t("components.gallery-skills.yourCopy"), hide: "md" }]}
        rows={rows}
      />
    </section>
  );
}
