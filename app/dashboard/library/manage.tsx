"use client";

import { teamShelfPath } from "@/components/team-shelf-path";
import { $t } from "@/i18n";
import { useRouter } from "next/navigation";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { Trash2 } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { useCan } from "@/components/role";


export function DeleteLibraryItem({
  kind,
  tenant,
  path,
  name,
  wholeFolder,
}: {
  kind: string;
  tenant: string;
  path: string;
  name: string;
  wholeFolder?: boolean;
}) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  // The library is the team's instructions: an admin's (instructions:write).
  const mayInstruct = useCan("instructions:write");
  if (!mayInstruct) return null;
  return (
    <>
      {confirmDialog}
      <Tooltip label={$t("library.manage.delete")}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={$t("library.manage.delete2", { name: String(name) })}
        className="hover:text-danger"
        onClick={async () => {
          if (!(await confirm({ title: $t("library.manage.deleteFromTheLibrary", { name: String(name) }), confirmLabel: $t("library.manage.delete") }))) return;
          // For standard skills the folder is the unit, not the SKILL.md file.
          const target = wholeFolder ? path.replace(/\/(SKILL|tool)\.md$/, "") : path;
          await fetch(teamShelfPath(kind), {
            method: "DELETE",
            headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
            body: JSON.stringify({ path: target }),
          });
          router.refresh();
        }}
      >
        <Trash2 />
      </Button>
      </Tooltip>
    </>
  );
}
