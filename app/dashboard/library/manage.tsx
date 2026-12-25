"use client";

import { teamShelfPath } from "@/components/team-shelf-path";
import { $t } from "@/i18n";
import { sendWrite } from "@/components/send-write";
import { Toast } from "@foldrun/ui/react/toast";
import { useState } from "react";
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
  const [error, setError] = useState<string | null>(null);
  if (!mayInstruct) return null;
  return (
    <>
      {confirmDialog}
      {error && <Toast ms={8000} onDone={() => setError(null)}>{error}</Toast>}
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
          const failed = await sendWrite(teamShelfPath(kind), {
            method: "DELETE",
            headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
            body: JSON.stringify({ path: target }),
          });
          setError(failed && $t("library.manage.couldNotDelete", { name, reason: failed }));
          if (!failed) router.refresh();
        }}
      >
        <Trash2 />
      </Button>
      </Tooltip>
    </>
  );
}
