"use client";

import { $t } from "@/i18n";
import { sendWrite } from "@/components/send-write";
import { Toast } from "@foldrun/ui/react/toast";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Chip, Tag } from "@foldrun/ui/react/page";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { useCan } from "@/components/role";

/**
 * The badge beside a library tool that came from the gallery: current, or
 * behind the version the platform ships now — with the one-click that
 * closes the gap. An install is a copy on purpose; this is what keeps a
 * copy from being forgotten.
 */
export function GalleryDrift({ tenant, name, status }: { tenant: string; name: string; status: "current" | "differs" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Replacing the library copy is the team's instructions: an admin's.
  const mayInstruct = useCan("instructions:write");
  if (status === "current") {
    return (
      <Tooltip label={$t("library.gallery-drift.installedFromTheGalleryAndIdentical")}>
        <span>
          <Tag>{$t("library.gallery-drift.galleryCurrent")}</Tag>
        </span>
      </Tooltip>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      {error && <Toast ms={8000} onDone={() => setError(null)}>{error}</Toast>}
      <Tooltip label={$t("library.gallery-drift.installedFromTheGalleryButNot")}>
        <span>
          <Chip tone="warn">{$t("library.gallery-drift.galleryDiffers")}</Chip>
        </span>
      </Tooltip>
      <Tooltip label={$t("library.gallery-drift.replaceThisCopyWithTheGallery")}>
      <button
        disabled={busy || !mayInstruct}
        onClick={async (e) => {
          e.preventDefault();
          e.stopPropagation();
          setBusy(true);
          const failed = await sendWrite("/v1/organization/gallery", {
            method: "POST",
            headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
            body: JSON.stringify({ tool: name }),
          });
          setBusy(false);
          setError(failed && $t("library.gallery-drift.couldNotUpdate", { name, reason: failed }));
          if (!failed) router.refresh();
        }}
        className="text-xs font-medium text-link underline underline-offset-2 disabled:opacity-50"
      >
        {busy ? $t("library.gallery-drift.updating") : $t("library.gallery-drift.updateToGalleryVersion")}
      </button>
      </Tooltip>
    </span>
  );
}
