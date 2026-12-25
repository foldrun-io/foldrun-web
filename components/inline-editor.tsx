"use client";

// Expand-in-place editor for one markdown file.
//
// The assets list has always opened rows inline; agents and flows sent you to
// a separate editor page instead. Same file, same edit — so it's the same
// interaction here. Loads lazily, saves with ⌘S, and tells the page to
// re-render afterwards so derived views (badges, step lists, the graph) catch
// up with what you just wrote.

import { teamShelfPath } from "@/components/team-shelf-path";
import { $t } from "@/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Callout, Chip } from "@foldrun/ui/react/page";
import { useShortcut } from "@/components/mod-key";
import { useCan, useViewerId } from "@/components/role";
import type { Vocabulary } from "@/lib/completions";
import { SmartTextarea } from "@/components/smart-textarea";
import { isDefinitionFile, kindQualifiedPath } from "@/components/editor-context-model";
import { CodeEditor, isCodePath } from "@/components/code-editor";
import { VERSION_RESTORED, versionKey } from "@/components/versions";
import { Markdown, Frontmatter } from "@/components/markdown";
import { useHydrated } from "@/components/browser-value";

/** Whether the last view chosen in this browser was Read. */
function rememberedRead(): boolean {
  try {
    return window.localStorage.getItem("foldrun.editor.view") === "read";
  } catch {
    // a browser with site data blocked still gets the toggle, just not the memory
    return false;
  }
}

interface SaveFinding {
  level: "error" | "warn" | "info";
  rule: string;
  /** A project file's answer; the organization's AGENTS.md says file and line. */
  where?: string;
  file?: string;
  line?: number;
  message: string;
}

// A YAML parse error names where it failed — "bad indentation of a sequence
// entry at line 12, column 14". Pulling the number out is what connects the
// message to the gutter; without it the reader counts lines by hand.
const errorLineOf = (message: string | null): number | null => {
  const m = message?.match(/\bline (\d+)/);
  return m ? Number(m[1]) : null;
};

export function InlineEditor({
  workspace,
  models,
  tenant,
  path,
  libraryKind,
  accountFile = false,
  accountFileSha = null,
  initialContent,
  rows,
  onSaved,
  onDirtyChange,
  hideSibling = false,
  toolbarTarget = null,
  bare = false,
  keepDraft = false,
  fileSha,
  noViewSwitch = false,
}: {
  /** No Edit/Read switch: the host shows the reading view itself (a tool,
   *  skill or document page, which has no tabs and no switches). */
  noViewSwitch?: boolean;
  /** No rule and gap above it — the host already frames it (a drawer tab). */
  /** Keep unsaved text in this tab (sessionStorage) while it is dirty, and
   *  offer it back when the editor opens again: Back and Forward, a tab
   *  switch on an entity's own page, never lose an edit (owner, 12 Dec 2026). */
  keepDraft?: boolean;
  /** A project file handed in with initialContent: its sha256 as read, so its
   *  save goes only over that version (ifMatch). */
  fileSha?: string | null;
  bare?: boolean;
  /** Where the view switch, Save and status render when a host has a header
   *  for them — the editor shell. Null keeps them on the editor itself. */
  toolbarTarget?: HTMLElement | null;
  /**
   * The workspace this file belongs to. Omitted at account scope, matching
   * SmartTextarea and FrontmatterForm: there is no workspace to draw agent,
   * script or secret names from. Schema and supplied model completions still work.
   */
  workspace?: string;
  models?: Vocabulary["models"];
  tenant: string;
  path: string;
  /** Set for an account-library file — it reads and writes a different store. */
  libraryKind?: string;
  /** The account's own AGENTS.md (/v1/organization/agents-md): every workspace's
   *  shared context. Never saved past the deploy's checks — no "save anyway". */
  accountFile?: boolean;
  /** The account file's sha256 as the server read it (null: no file) — sent
   *  back as ifMatch, and replaced by each save's answer. From the server, not
   *  hashed here: a self-hosted dashboard on plain HTTP has no crypto.subtle. */
  accountFileSha?: string | null;
  /**
   * The file's text, when the server already has it.
   *
   * A row that expands in place cannot know its content in advance, so the
   * default is to fetch on open. A dedicated edit page *does* know — it read
   * the file to render — and re-fetching it over HTTP would trade a rendered
   * page for a loading flicker. Supplying it here skips the round trip.
   */
  initialContent?: string;
  /** Taller on a page of its own than in a list row. */
  rows?: number;
  onSaved?: () => void;
  /** Fires as the unsaved state changes, so a host can say "the Test button
   *  runs what is on disk, and that is not what you are looking at". */
  onDirtyChange?: (dirty: boolean) => void;
  /** The host already shows the tool's files as tabs, so the "program this
   *  tool runs" line would be a second way to the same place. */
  hideSibling?: boolean;
}) {
  // The account's AGENTS.md and the library are the team's instructions.
  const mayWrite = useCan(accountFile || libraryKind ? "instructions:write" : "project:write");
  const router = useRouter();
  const [content, setContent] = useState<string | null>(initialContent ?? null);
  const [saved, setSaved] = useState<string | null>(initialContent ?? null);
  // The account's file is also written by the controls beside it in Settings:
  // a refresh that brings new text, while nothing of ours is unsaved, is taken
  // — otherwise saving prose put the old frontmatter back (Codex review).
  const [seenInitial, setSeenInitial] = useState(initialContent);
  const [baseSha, setBaseSha] = useState<string | null>(accountFileSha);
  // The same for a project file the page hands in (its AGENTS.md beside the
  // settings that write it): a clean editor takes the new text and version.
  const [fileBase, setFileBase] = useState<string | null | undefined>(fileSha);
  // Which file that handed-in version belongs to: another file this editor
  // switches to (a folder tool's program) never takes it (Codex).
  const [handedPath] = useState<string | null>(initialContent !== undefined ? path : null);
  // Each adoption counts, so the version recorded for this file is replaced
  // even when the page sent none (Files): the next save is not checked
  // against the text that was there before (Codex).
  const [adopted, setAdopted] = useState(0);
  // The texts saves made here have replaced: a refresh asked for by an earlier
  // save may still bring one, and it is not a newer file.
  const [replaced, setReplaced] = useState<string[]>([]);
  if (initialContent !== undefined && initialContent !== seenInitial) {
    setSeenInitial(initialContent);
    if (replaced.length && initialContent === saved) setReplaced([]);
    // The same text back (a save's own refresh) keeps the version that save
    // recorded; only different bytes are adopted (Codex).
    if (content === saved && initialContent !== saved && !replaced.includes(initialContent)) {
      setContent(initialContent);
      setSaved(initialContent);
      if (accountFile) setBaseSha(accountFileSha);
      else {
        setFileBase(fileSha);
        setAdopted((n) => n + 1);
      }
    }
  }
  // Which file `content`/`saved` currently hold. A folder tool switches files
  // by changing `path` on this same editor (the host no longer remounts it),
  // so until the new file has loaded, `content` still holds the previous one —
  // and this is how the view knows not to show it as if it were the new file.
  const [loadedPath, setLoadedPath] = useState(path);
  // Text we have already loaded, keyed by path. A tab opened before comes back
  // instantly — no refetch, no loading box, nothing below it reflows. The save
  // path keeps it fresh.
  const cache = useRef<Map<string, string>>(new Map());
  // A project file's sha256 as it was read, by path (Codex, 12 Dec 2026): a
  // save goes only over the text this editor loaded, so a card elsewhere on
  // the page (a timezone, a description) is never silently undone.
  const readSha = useRef<Map<string, string | null>>(new Map());
  const projectFile = !accountFile && !libraryKind;
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A save the deploy's checks refused (FOL-57): saving anyway is one click,
  // never the default — the file goes live the moment it is saved.
  // Keyed to the exact path and text that was refused: switching file or
  // editing it again means a fresh, checked save (Codex review).
  const [refused, setRefused] = useState<string | null>(null);
  const saveKey = useShortcut("S");
  // What the checks found in the file as it was last saved: the save went
  // through, and the Checks page lists the same. Gone at the next save.
  const [findings, setFindings] = useState<{ path: string; list: SaveFinding[] } | null>(null);
  // Past versions live in one place, the page's ••• → Versions (owner,
  // 13 Dec 2026), never under the editor. A restore there is read back here.

  // Tools are structured config, not prose — fields beat both raw text and a
  // rendered preview, because there is nothing to render but a key/value block.
  // Markdown renumbers ordered lists, so a flow's `1. 1. 2.` would render as
  // `1. 2. 3.` — silently destroying the parallel groups the numbers encode.
  const isFlow = !libraryKind && path.startsWith("flows/");
  // What kind of file this is, read from its path the way core reads it
  // (completions, the schema). A library file's own path is relative to its
  // shelf — "aweger/tool.md" — so its shelf goes in front: without it core
  // read every library tool, hook and skill as a knowledge note and offered
  // a note's fields (owner, 13 Dec 2026). Reads and saves keep `path`.
  const kindPath = kindQualifiedPath(path, libraryKind);

  // One file, two ways to look at it: the text you edit, and a reading view
  // of the same bytes. Tools included — they used to open into a generated
  // key/value form instead, which meant the one kind of document people were
  // most wary of was also the one that didn't behave like a document. A tool
  // is markdown; it opens as markdown, edits as markdown, and its Read view
  // renders the frontmatter and the code block like any other file's.

  // Which view you last chose, remembered across files and visits.
  //
  // The toggle used to sit under the textarea, which on a long file is a
  // screen or two below the fold — so for anyone who does not read markdown
  // or YAML the reading view may as well not have existed. It is now a
  // control at the top, and the choice sticks: someone who works in Read
  // should not have to rediscover it on every file they open.
  const isTool = /(^|\/)tools\//.test(kindPath);
  // Read once, after hydration (false on the server, so the two agree) —
  // not on every render, where another tab's choice would switch this
  // editor while someone types in it (Codex).
  const hydrated = useHydrated();
  const [stored, setStored] = useState<boolean | null>(null);
  if (hydrated && stored === null) setStored(rememberedRead());
  const remembered = stored ?? false;
  // A choice made here, over what was remembered; null until one is.
  const [chosen, setChosen] = useState<boolean | null>(null);
  // The remembered Read preference is for prose someone chose to *read*.
  // A tool is opened to be worked on: restoring "read" onto it made the
  // kind people edit most open in the one mode where nothing can change.
  const viewFor = (tool: boolean) => chosen ?? (!tool && remembered);
  // Moving between a tool and prose: prose takes the remembered view again,
  // a tool keeps the one on screen.
  const [wasTool, setWasTool] = useState(isTool);
  if (wasTool !== isTool) {
    setWasTool(isTool);
    setChosen(isTool ? viewFor(wasTool) : null);
  }
  const showAlt = viewFor(isTool);

  const chooseView = (next: boolean) => {
    setChosen(next);
    // A tool's toggle is per-visit: choosing Read on one tool must not flip
    // every document on the account into Read.
    if (isTool) return;
    try {
      window.localStorage.setItem("foldrun.editor.view", next ? "read" : "edit");
    } catch {
      // as above
    }
  };
  const dirty = content !== null && content !== saved;
  const hasInitial = initialContent !== undefined;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // The kept draft: written while dirty, cleared once saved or discarded.
  const viewerId = useViewerId();
  const draftKey = keepDraft ? draftKeyFor({ viewer: viewerId, tenant, workspace, libraryKind, accountFile, path }) : null;
  const [restored, setRestored] = useState(false);
  // The version a restored draft was made from: its save goes only over that
  // (a newer save by someone else is a 409), until it is saved or dropped.
  const [draftBase, setDraftBase] = useState<string | null | undefined>(undefined);
  // The version the text on screen came from, in one order everywhere: a
  // restored draft's own, else what the page handed in or the last save,
  // else what this editor read (Codex).
  const baseOf = (): string | null | undefined =>
    draftBase !== undefined
      ? draftBase
      : readSha.current.has(path)
        ? readSha.current.get(path)
        : path === handedPath && fileBase !== undefined
          ? fileBase
          : undefined;
  // A handed-in version that changed (a settings card wrote the file) is this
  // file's version from now, over what an earlier save recorded.
  useEffect(() => {
    if (handedPath === null) return;
    if (fileBase !== undefined) readSha.current.set(handedPath, fileBase);
    else if (adopted > 0) readSha.current.delete(handedPath);
  }, [handedPath, fileBase, adopted]);
  // Offered back after the page has mounted (the server cannot see this
  // tab's storage, so restoring while rendering would not match it): the
  // draft goes into the editor, marked, with a way to drop it.
  const [offeredFor, setOfferedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!draftKey || saved === null || offeredFor === draftKey) return;
    let kept: { text: string; base?: string | null } | null = null;
    try {
      const raw = sessionStorage.getItem(draftKey);
      kept = raw === null ? null : (JSON.parse(raw) as { text: string; base?: string | null });
    } catch {
      kept = null;
    }
    queueMicrotask(() => {
      setOfferedFor(draftKey);
      if (kept && typeof kept.text === "string" && kept.text !== saved) {
        if (projectFile && kept.base !== undefined) setDraftBase(kept.base);
        setContent(kept.text);
        setRestored(true);
      }
    });
  }, [draftKey, saved, offeredFor, projectFile]);
  // Kept while dirty (with its version), cleared once saved or dropped; only
  // after the offer above, so a draft is never cleared before it is read.
  useEffect(() => {
    if (!draftKey || offeredFor !== draftKey || content === null || saved === null) return;
    try {
      if (content !== saved) sessionStorage.setItem(draftKey, JSON.stringify({ text: content, base: baseOf() }));
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* storage full or off: nothing kept */
    }
  });
  // A tab closed or reloaded with edits in it asks first. Soft navigations
  // inside the app are the host's to guard (the shell does), since Next's
  // router never fires this.
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  // A script tool is two files — the definition and the program it runs — and
  // the editor opens one of them. Without a way across, the half you actually
  // write was reachable only by leaving for the file tree and finding it by
  // hand: the "new tool" flow dropped you on a manifest with no visible route
  // to its code.
  //
  // The link comes from the definition itself (`run:`), not from a directory
  // listing, so it is exactly the file this tool runs and it works the same
  // at workspace and account scope. A scope-qualified `run:` is a SHARED
  // script that other tools point at too — editing it from here would be
  // editing something that is not only this tool's, so no link is offered.
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const programName =
    isTool && /(^|\/)tool\.md$/.test(path) && content
      ? /^run:[ \t]*(\S+)[ \t]*$/m.exec(content)?.[1]
      : undefined;
  const sibling =
    programName && !/^(workspace|account|shared|library)\//.test(programName)
      ? { label: programName.replace(/^\.\//, ""), file: `${folder}/${programName.replace(/^\.\//, "")}` }
      : isTool && folder && !path.endsWith(".md")
        ? { label: "tool.md", file: `${folder}/tool.md` }
        : null;
  const siblingHref = sibling
    ? libraryKind
      ? `/dashboard/library/edit?kind=${libraryKind}&path=${encodeURIComponent(sibling.file)}${tenant !== "default" ? `&tenant=${tenant}` : ""}`
      : `/dashboard/${workspace}/edit?path=${encodeURIComponent(sibling.file)}${tenant !== "default" ? `&tenant=${tenant}` : ""}`
    : null;

  // One place decides which store a file lives in; everything below is scope-blind.
  const readUrl = accountFile
    ? "/v1/organization/agents-md"
    : libraryKind
      ? `${teamShelfPath(libraryKind)}?path=${encodeURIComponent(path)}`
      : `/v1/projects/${workspace}/source?path=${encodeURIComponent(path)}`;
  const writeUrl = accountFile ? "/v1/organization/agents-md" : libraryKind ? teamShelfPath(libraryKind) : `/v1/projects/${workspace}/source`;

  useEffect(() => {
    // Already supplied by the server — nothing to fetch. Declared inside the
    // effect rather than as a guard around it so the hook order never varies.
    if (hasInitial) return;
    let live = true;
    // A cache hit resolves in a microtask (no paint of a loading box); a miss
    // goes to the network. Both settle through the same .then, so every
    // setState here is async — the loading state is derived from loadedPath,
    // not set synchronously in the effect body.
    const cached = cache.current.get(path);
    // Text and its version travel together, and are kept only if this read
    // is still the current one (a late answer never pairs one version's text
    // with another's hash, Codex).
    const source: Promise<{ text: string; sha?: string | null }> =
      cached !== undefined
        ? Promise.resolve({ text: cached })
        : fetch(readUrl, { headers: { "x-foldrun-organization": tenant } }).then(async (r) => {
            // No file yet is an empty one, saved only while there is still
            // none (ifMatch null); any other failure is an error, never an
            // empty file a save would lay over what is there (Codex).
            if (r.status === 404 && projectFile) return { text: "", sha: null };
            if (!r.ok) throw new Error(String(r.status));
            const d = (await r.json()) as { content?: string; sha256?: string };
            return { text: (d.content ?? "") as string, ...(typeof d.sha256 === "string" ? { sha: d.sha256 } : {}) };
          });
    source
      .then(({ text, sha }) => {
        if (!live) return;
        if (sha !== undefined) readSha.current.set(path, sha);
        cache.current.set(path, text);
        setContent(text);
        setSaved(text);
        setLoadedPath(path);
        setError(null);
      })
      .catch(() => live && setError($t("components.inline-editor.couldNotLoadThisFile")));
    return () => {
      live = false;
    };
  }, [readUrl, path, tenant, hasInitial, projectFile]);

  // A version restored from the page's Versions sheet: a clean editor takes
  // the restored text and its version; one holding unsaved text keeps it and
  // says why its save may now be refused.
  const restoredKey = accountFile ? null : versionKey(tenant, libraryKind ? { libraryKind } : workspace ? { workspace } : null, path);
  // What the editor holds now, read when a restore's answer lands: typing or
  // another file picked while it was on its way wins over it (Codex review).
  const live = useRef({ path, dirty });
  useEffect(() => {
    live.current = { path, dirty };
  }, [path, dirty]);
  useEffect(() => {
    if (!restoredKey) return;
    const on = (e: Event) => {
      if ((e as CustomEvent<{ key: string }>).detail?.key !== restoredKey) return;
      if (dirty) {
        setError($t("components.inline-editor.restoredWhileEditing"));
        return;
      }
      const asked = path;
      fetch(readUrl, { headers: { "x-foldrun-organization": tenant } })
        .then((r) => (r.ok ? (r.json() as Promise<{ content?: string; sha256?: string }>) : null))
        .then((d) => {
          if (live.current.path !== asked) return;
          if (live.current.dirty) {
            setError($t("components.inline-editor.restoredWhileEditing"));
            return;
          }
          if (!d || typeof d.content !== "string") return;
          if (typeof d.sha256 === "string") readSha.current.set(path, d.sha256);
          cache.current.set(path, d.content);
          setContent(d.content);
          setSaved(d.content);
          setError(null);
        })
        .catch(() => setError($t("components.inline-editor.couldNotLoadThisFile")));
    };
    window.addEventListener(VERSION_RESTORED, on);
    return () => window.removeEventListener(VERSION_RESTORED, on);
  }, [restoredKey, dirty, readUrl, tenant, path]);

  const save = async (anyway = false) => {
    if (content === null) return;
    setStatus($t("components.inline-editor.saving"));
    setError(null);
    setRefused(null);
    setFindings(null);
    const res = await fetch(writeUrl, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      // Checked unless the person said "save anyway" (FOL-57). The account's
      // file is always checked, and saved only over the text this editor
      // loaded (ifMatch): never over a change made since, here or elsewhere.
      body: JSON.stringify(
        accountFile
          ? { content, ifMatch: baseSha }
          : { path, content, ...(anyway ? {} : { check: true }), ...(projectFile && baseOf() !== undefined ? { ifMatch: baseOf() } : {}) },
      ),
    });
    if (res.ok) {
      const answer = (await res.clone().json().catch(() => ({}))) as { sha256?: string; content?: string; issues?: SaveFinding[] };
      // The file as the server stored it (one final newline): that is what
      // the hash is of. Text typed while the save was on its way stays.
      const stored = answer.content ?? content;
      if (accountFile) setBaseSha(answer.sha256 ?? baseSha);
      if (projectFile && answer.sha256) {
        readSha.current.set(path, answer.sha256);
        if (path === handedPath) setFileBase(answer.sha256);
      }
      setDraftBase(undefined);
      setRestored(false);
      if (saved !== null && hasInitial) setReplaced((r) => [...r, saved].filter((t) => t !== stored));
      setSaved(stored);
      setContent((now) => (now === content ? stored : now));
      cache.current.set(path, stored); // keep the cache in step with disk
      setFindings(answer.issues?.length ? { path, list: answer.issues } : null);
      setStatus($t("components.inline-editor.saved"));
      setTimeout(() => setStatus(null), 1500);
      onSaved?.();
      router.refresh();
    } else {
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: { level: string }[] };
      setStatus(null);
      setError(
        res.status === 409 && accountFile
          ? $t("components.inline-editor.agentsMdChangedSinceThisPage")
          : res.status === 409 && projectFile
            ? $t("components.inline-editor.fileChangedSinceLoaded")
            : (data.error ?? $t("components.inline-editor.saveFailed", { status: String(res.status) })),
      );
      // Every workspace reads the account's file: a broken one is never saved anyway.
      setRefused(!accountFile && res.status === 422 && (data.issues ?? []).some((i) => i.level === "error") ? `${path}\n${content}` : null);
    }
  };

  if (content === null || loadedPath !== path) {
    // Hold the editor's height while it loads, so the panels below it (the
    // Test box on a tool) do not jump up and then back down on every switch.
    // `loadedPath !== path` is the just-switched, not-yet-loaded window — the
    // buffer still holds the previous file, which must not render as this one.
    return (
      <div className={bare ? "" : "mt-3 border-t border-line-faint pt-3"}>
        <div
          className="flex items-center justify-center rounded-lg border border-line bg-sunken/60 text-xs text-fg-subtle"
          style={{ minHeight: `${(rows ?? 16) * 1.6 * 12.5 + 16}px` }}
        >
          {error ?? $t("components.inline-editor.loading")}
        </div>
      </div>
    );
  }

  // The second view, or why this file hasn't got one. Computed here rather
  // than above so `content` is known to be loaded.
  // A tool's or a hook's definition has nothing to read beyond its fields,
  // which its page shows as a form: no Read, no switch (owner, 13 Dec 2026:
  // no tabs).
  const definition = isDefinitionFile(kindPath);
  const alt: { label: string; node: ReactNode } | { label: string; why: string } | null = noViewSwitch || definition
    ? null
    : isFlow
      ? {
          label: $t("components.inline-editor.read"),
          why:
            $t("components.inline-editor.theBoardAboveIsThisFlow") +
            $t("components.inline-editor.renumberedAndTheParallelGroupsWould"),
        }
      : path.endsWith(".md")
        ? {
            label: $t("components.inline-editor.read"),
            node: (
              <div className="rounded-lg border border-line bg-surface p-4 text-sm text-fg-secondary">
                <Frontmatter raw={content} />
                <Markdown text={content.replace(/^---[\s\S]*?\n---\n?/, "")} />
              </div>
            ),
          }
        : null;
  const altNode = alt && "node" in alt ? alt.node : null;

  return (
    <div className={toolbarTarget ? "pt-3" : bare ? "" : "mt-3 border-t border-line-faint pt-3"}>
      {siblingHref && sibling && !hideSibling && (
        <p className="mb-2 text-xs text-fg-muted">
          {sibling.label === "tool.md" ? $t("components.inline-editor.theDefinitionForThisProgram") : $t("components.inline-editor.theProgramThisToolRuns")}
          <a href={siblingHref} className="font-medium text-fg underline underline-offset-2 hover:text-fg-secondary">
            {sibling.label}
          </a>
        </p>
      )}
      {/* The view switch, centred in a row of its own above the editor — it
          used to float in the editor's corner, over the first line of text.
          The reason Read is unavailable, or that it is not editable, sits
          beside it. In the shell the header carries all of this. */}
      {alt && !toolbarTarget && (
        <div className="mb-2 flex items-center justify-center gap-3">
          <div className="inline-flex h-8 items-center rounded-md border border-line bg-sunken p-0.5">
            <button
              type="button"
              onClick={() => chooseView(false)}
              className={`h-full rounded-sm px-2.5 text-xs font-medium transition-colors ${!showAlt ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.06)]" : "text-fg-muted hover:text-fg"}`}
            >
              {$t("components.inline-editor.edit")}
            </button>
            <button
              type="button"
              onClick={() => altNode && chooseView(true)}
              disabled={!altNode}
              className={`h-full rounded-sm px-2.5 text-xs font-medium transition-colors ${!altNode ? "cursor-not-allowed text-fg-subtle opacity-60" : showAlt ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.06)]" : "text-fg-muted hover:text-fg"}`}
            >
              {alt.label}
            </button>
          </div>
          {!altNode && "why" in alt && <span className="text-xs text-fg-subtle">{alt.why}</span>}
        </div>
      )}
      <div className="relative">
        {showAlt && altNode ? (
          altNode
        ) : isCodePath(path) ? (
          // A program gets a code editor: highlighting, bracket matching,
          // indent-aware Enter. Prose keeps the textarea that owns the [[ ]]
          // and frontmatter completions.
          <CodeEditor
            workspace={workspace}
            tenant={tenant}
            path={path}
            value={content}
            onChange={(v) => mayWrite && setContent(v)}
            onSave={() => mayWrite && dirty && void save()}
            rows={rows}
            readOnly={!mayWrite}
          />
        ) : (
          <SmartTextarea
            models={models}
            errorLine={errorLineOf(error)}
            workspace={workspace}
            tenant={tenant}
            path={kindPath}
            value={content}
            onChange={(v) => mayWrite && setContent(v)}
            onSave={() => mayWrite && dirty && void save()}
            rows={rows}
          />
        )}
      </div>
      {(() => {
        const bar = (
          <div className={toolbarTarget ? "flex flex-wrap items-center gap-2" : "mt-2 flex flex-wrap items-center gap-2"}>
            {toolbarTarget && alt && (
              <div className="inline-flex h-8 items-center rounded-md border border-line bg-sunken p-0.5">
                <button
                  type="button"
                  onClick={() => chooseView(false)}
                  className={`h-full rounded-sm px-2.5 text-xs font-medium transition-colors ${!showAlt ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.06)]" : "text-fg-muted hover:text-fg"}`}
                >
                  {$t("components.inline-editor.edit")}
                </button>
                <Tooltip label={!altNode && "why" in alt ? alt.why : undefined}>
                  <span className="inline-flex h-full">
                    <button
                      type="button"
                      onClick={() => altNode && chooseView(true)}
                      disabled={!altNode}
                      className={`h-full rounded-sm px-2.5 text-xs font-medium transition-colors ${!altNode ? "cursor-not-allowed text-fg-subtle opacity-60" : showAlt ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.06)]" : "text-fg-muted hover:text-fg"}`}
                    >
                      {alt.label}
                    </button>
                  </span>
                </Tooltip>
              </div>
            )}
            <Tooltip label={mayWrite ? saveKey : $t("components.inline-editor.yourRoleIsViewerSavingNeeds")}>
              <span className="inline-flex">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void save()}
                  disabled={!dirty || !mayWrite}
                >
                  {$t("components.inline-editor.save")}
                </Button>
              </span>
            </Tooltip>
            {dirty && <Chip tone="warn">{$t("components.inline-editor.unsaved")}</Chip>}
            {restored && dirty && (
              <span className="inline-flex items-center gap-2 text-xs text-fg-muted">
                {$t("components.inline-editor.draftRestored")}
                <button
                  type="button"
                  className="text-link underline underline-offset-2"
                  onClick={() => {
                    setContent(saved);
                    setRestored(false);
                    setDraftBase(undefined);
                  }}
                >
                  {$t("components.inline-editor.discardDraft")}
                </button>
              </span>
            )}
            {status && <Chip tone="good">{status}</Chip>}
            {error && <Chip tone="bad" className="max-w-full whitespace-normal">{error}</Chip>}
            {refused !== null && refused === `${path}\n${content}` && mayWrite && (
              <Tooltip label={$t("components.inline-editor.saveWithTheErrorsTheFile")}>
                <button
                  type="button"
                  onClick={() => void save(true)}
                  className="text-xs font-medium text-danger underline underline-offset-2 hover:opacity-80"
                >
                  {$t("components.inline-editor.saveAnyway")}
                </button>
              </Tooltip>
            )}
            {!toolbarTarget && <span className="ms-auto font-mono text-xs text-fg-subtle">{path}</span>}
          </div>
        );
        return toolbarTarget ? createPortal(bar, toolbarTarget) : bar;
      })()}
      {findings?.path === path && (
        <Callout tone={findings.list.some((f) => f.level !== "info") ? "warning" : "info"} role="status" className="mt-2 p-3 text-sm">
          <p className="font-medium">{$t("components.inline-editor.savedWithFindings", { n: findings.list.length })}</p>
          <ul className="mt-1 space-y-1">
            {findings.list.map((f, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                <span className="me-2 font-mono text-xs text-fg-muted">{f.where ?? `${f.file ?? path}${f.line ? `:${f.line}` : ""}`} · {f.rule}</span>
                {f.message}
              </li>
            ))}
          </ul>
        </Callout>
      )}
      {/* ⌘S and the suggestions are invisible until someone tries them, so the
          hint is not decoration. Editing an account file additionally changes
          every workspace at once, and nothing else here says so — the path
          looks the same as a local one. */}
      {!toolbarTarget && (
      <p className="mt-1.5 text-xs text-fg-subtle">
        {/^(workspace\/)?state\//.test(path)
          ? $t("components.inline-editor.sSavesTabIndents", { key: saveKey })
          : isCodePath(path)
          ? $t("components.inline-editor.sSavesTabIndentsTestRuns", { key: saveKey })
          : $t("components.inline-editor.sSavesSuggestionsAppearAsYou", { key: saveKey })}
        {libraryKind && $t("components.inline-editor.sharedWithEveryWorkspace")}
      </p>
      )}
    </div>
  );
}

/** Where an editor keeps unsaved text in this tab (keepDraft): one place,
 *  so a host that leaves on purpose can drop it. */
export function draftKeyFor(p: { viewer?: string; tenant: string; workspace?: string; libraryKind?: string; accountFile?: boolean; path: string }): string {
  // Per person: a tab another member signs into never shows someone else's draft (Codex).
  return `foldrun-draft:${p.viewer ?? ""}:${p.tenant}:${p.workspace ?? ""}:${p.libraryKind ?? (p.accountFile ? "account" : "project")}:${p.path}`;
}
