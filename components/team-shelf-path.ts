import type { LibraryKind } from "@/lib/library";
import { $t } from "@/i18n";
import paths from "./team-shelf-paths.json" with { type: "json" };

const shelfPaths = paths satisfies Record<LibraryKind, string>;

export function teamShelfPath(kind: string) {
  if (!Object.hasOwn(shelfPaths, kind)) throw new Error($t("library.unknownShelf", { kind }));
  return shelfPaths[kind as LibraryKind];
}
