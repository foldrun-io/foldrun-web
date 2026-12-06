// A project's state/ files: what its runs carry between them. One walk for
// the project's State page and the team's (owner, 6 Dec 2026: State a door
// on the team sidebar "like knowledge and memory").

import fs from "node:fs";
import path from "node:path";
import { isEditablePath } from "@/lib/store";
import { currentLocale } from "@/i18n";

export interface StateFile {
  /** From the project's folder: `state/<rel>`. */
  path: string;
  /** Inside state/. */
  name: string;
  size: number;
  /** ISO time of the last change. */
  changed: string;
}

/** Every file under `<dir>/state`, sorted by path, only what the source API opens. */
export function listStateFiles(dir: string): StateFile[] {
  const out: StateFile[] = [];
  const walk = (within: string, depth: number) => {
    const root = path.join(dir, "state", within);
    // No symlink is followed, state/ itself included: the source API would refuse what it points at.
    let entries: fs.Dirent[];
    try {
      if (fs.lstatSync(root).isSymbolicLink() || depth > 32) return;
      entries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return; // gone, or a run is rewriting it: what is left still lists
    }
    for (const entry of entries) {
      const rel = within ? `${within}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel, depth + 1);
      // Only what the source API opens: a row that always fails to open is no row.
      else if (entry.isFile() && isEditablePath(`state/${rel}`)) {
        let st: fs.Stats;
        try {
          st = fs.statSync(path.join(root, entry.name));
        } catch {
          continue;
        }
        out.push({ path: `state/${rel}`, name: rel, size: st.size, changed: st.mtime.toISOString() });
      }
    }
  };
  walk("", 0);
  return out;
}

// One formatter per language and precision: a big state tree formats every file.
const FORMATS = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: string, digits: number): Intl.NumberFormat {
  const key = `${locale}:${digits}`;
  let f = FORMATS.get(key);
  if (!f) FORMATS.set(key, (f = new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits })));
  return f;
}

/** A file's size: digits in the page's language (Persian on a Persian page), units as written. */
export function humanSize(n: number): string {
  const num = (v: number, digits = 0) => numberFormat(currentLocale() === "fa" ? "fa-IR" : "en", digits).format(v);
  return n < 1024 ? `${num(n)} B` : n < 1024 ** 2 ? `${num(n / 1024, 1)} KB` : `${num(n / 1024 ** 2, 1)} MB`;
}
