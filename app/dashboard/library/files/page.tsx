// The whole account as one tree, in the editor shell.
//
// Every workspace's source plus the shared shelf, laid out as the disk is —
// `library/`, `workspaces/<name>/` and legacy `projects/<name>/` — because a file explorer that
// invents its own shape teaches the wrong thing. The platform's own
// bookkeeping (the revision store, runtime caches, file-store indexes) is
// not listed: real paths, but not files anyone reads here. A shared or
// workspace markdown file opens in the editor; a record opens pretty; the
// vault and the ledger say why they will not open.

import { $rich, $t } from "@/i18n";
import { scopeAllows } from "@/platform/scope";
import { viewerScope } from "@/server/users";
import Link from "@foldrun/ui/react/link";
import { readRetiredLibraryScript } from "@/server/retired-library-script";
import { documentDisplay } from "@/server/document-display";
import { LIBRARY_KINDS, type LibraryKind, readLibraryFile } from "@/lib/library";
import { listAccountFiles, readAccountFile, accountFileSealed, listWorkspaces, readWorkspaceFile, isEditablePath } from "@/lib/store";
import { EditorShell, type ContextSection } from "@/components/editor-shell";
import { CodeView } from "@/components/code-view";
import { kindOf, crumbs } from "@/components/editor-context-model";
import { nowMs } from "@/components/overview-model";
import { Card, EmptyState, PageHeader } from "@foldrun/ui/react/page";
import { FileText, Lock } from "lucide-react";

import { requestLocale } from "@/server/locale";
export const dynamic = "force-dynamic";

const isWorkspaceRoot = (root: string) => root === "workspaces" || root === "projects";

export default async function AccountFilesPage({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string; path?: string }>;
}) {
  await requestLocale();
  const { tenant = "default", path: filePath } = await searchParams;
  const now = nowMs();
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const rest = tenant !== "default" ? `&tenant=${tenant}` : "";

  // A member scoped to some workspaces sees only those, here as everywhere —
  // and this listing walks the whole account dir, workspaces included.
  const scope = await viewerScope();
  const inScope = (ws: string) => scopeAllows(scope, ws);
  const files = listAccountFiles(tenant).filter((f) => {
    const [head, ws] = f.split("/");
    if (head === "library" && ws === "scripts") return scope === null;
    return !isWorkspaceRoot(head) || !ws || inScope(ws);
  });
  const workspaces = listWorkspaces(tenant).filter((w) => inScope(w.name));
  const selected = filePath && files.includes(filePath) ? filePath : (filePath && files.find((f) => f.startsWith(`${filePath}/`))) || files.find((f) => !accountFileSealed(f)) || files[0];
  const segments = (selected ?? "").split("/");
  const isShared = segments[0] === "library" && segments[1] !== "scripts" && segments.length > 2;
  const owner = segments[1];
  const relative = segments.slice(2).join("/");
  const isWorkspaceFile = isWorkspaceRoot(segments[0]) && segments.length > 2 && !/^(?:agents\/[^/]+\/)?scripts\//.test(relative);
  let sealed = selected ? accountFileSealed(selected) : null;
  const workspaceSource = isWorkspaceFile && isEditablePath(relative);

  let downloadable = false;
  let content: string | null = null;
  try {
    if (!selected || sealed) content = null;
    else if (segments[0] === "library" && owner === "scripts") {
      const script = readRetiredLibraryScript(tenant, relative, 512 * 1024);
      downloadable = script !== null;
      if (script?.text !== undefined) content = script.text;
      else sealed = script?.tooLarge ? $t("library.files-page.previewTooLarge") : $t("library.files-page.previewUnavailable");
    } else if (isShared) content = readLibraryFile(tenant, owner as LibraryKind, relative);
    else if (workspaceSource) content = readWorkspaceFile(tenant, owner, relative);
    else {
      const got = readAccountFile(tenant, selected);
      if ("content" in got) content = got.content;
      else sealed = got.sealed.startsWith("too large") ? $t("library.files-page.previewTooLarge") : $t("library.files-page.previewUnavailable");
    }
  } catch {
    content = null;
  }

  // Markdown in a workspace or on the shelf is edited; anything else is shown.
  const registeredShelf = isShared && LIBRARY_KINDS.includes(owner as LibraryKind);
  const editable = content !== null && (registeredShelf || workspaceSource) && /\.(md|py|sh|[mc]?js|ts|rb|sql|graphql|gql|proto|txt|json|ya?ml|toml)$/i.test(selected ?? "");
  const kind = selected ? (isWorkspaceFile ? kindOf(relative) : isShared ? kindOf(`${owner}/${relative}`) : "other") : "other";

  const documentPath = isShared ? `${owner}/${relative}` : isWorkspaceFile ? relative : selected ?? "";
  const sections: ContextSection[] = [];
  if (selected) {
    if (isWorkspaceFile) {
      sections.push({
        title: $t("library.files-page.where"),
        items: [
          { label: owner, href: `/dashboard/${owner}${qs}`, meta: $t("common.workspaceOne") },
          ...(workspaceSource ? [{ label: $t("library.files-page.openInItsEditor"), href: `/dashboard/${owner}/edit?path=${encodeURIComponent(relative)}${rest}` }] : []),
        ],
      });
    } else if (isShared) {
      sections.push({
        title: $t("library.files-page.where"),
        items: [
          { label: `shared ${owner}`, href: `/dashboard/library?kind=${owner}${rest}`, meta: "shelf" },
          { label: $t("library.files-page.openInTheShelfEditor"), href: `/dashboard/library/edit?kind=${owner}&path=${encodeURIComponent(relative)}${rest}` },
        ],
      });
    } else {
      sections.push({ title: $t("library.files-page.where"), items: [{ label: $t("library.files-page.accountRoot"), meta: sealed ? "sealed" : $t("library.files-page.readOnlyHere"), tone: "muted" }] });
    }
  }
  sections.push({
    title: $t("library.files-page.thisTree"),
    items: [
      { label: "library/", href: `/dashboard/library${qs}`, meta: $t("library.files-page.theSharedShelf") },
      { label: "workspaces/", href: `/dashboard${qs}`, meta: `${workspaces.length}` },
    ],
  });

  const viewer =
    !selected ? undefined
    : sealed ? (
      <Card className="flex items-start gap-3 p-5">
        <Lock className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
        <div className="min-w-0">
          <p className="font-mono text-sm text-fg [overflow-wrap:anywhere]">{selected}</p>
          <p className="mt-1 text-sm text-fg-muted">{$t("library.files-page.thisFileIsOnDiskAnd", { sealed: sealed })}</p>
        </div>
      </Card>
    )
    : content !== null && !editable ? <CodeView path={selected} text={content} />
    : undefined;

  return (
    <EditorShell
      tenant={tenant}
      {...(editable && isWorkspaceFile ? { workspace: owner } : {})}
      {...(editable && isShared ? { libraryKind: owner } : {})}
      files={files}
      selected={editable ? relative : selected}
      treeSelected={selected}
      linkBase="/dashboard/library/files"
      linkSuffix={rest}
      rootName={tenant}
      treeReadOnly
      content={editable ? content : null}
      viewer={viewer}
      crumbs={[{ label: tenant, href: `/dashboard${qs}` }, ...(selected ? crumbs(selected).map((c, i, arr) => (i < arr.length - 1 ? { label: c.label, href: `/dashboard/library/files?path=${encodeURIComponent(c.prefix)}${rest}` } : { label: c.label })) : [])]}
      chips={[]}
      documentHeader={documentDisplay(tenant, isWorkspaceFile ? owner : undefined, documentPath, content)}
      kindLabel={sealed ? "sealed" : editable ? kind : /\.jsonl?$/i.test(selected ?? "") ? "record" : "file"}
      issues={[]}
      lastChange={null}
      sections={sections}
      now={now}
      header={
        <>
          {downloadable && <a className="text-link underline underline-offset-2" download href={`/dashboard/library/files/download?path=${encodeURIComponent(relative)}${rest}`}>{$t("components.file-browser.download")}</a>}
          <PageHeader
            title={$t("components.nav-model.files")}
            description={
              <>
                {$rich("library.files-page.theWholeAccountAsOneTree", { length: String(files.length), link: (chunks) => <Link href={`/dashboard/library${qs}`} className="text-link underline underline-offset-2">{chunks}</Link> })}
              </>
            }
            className="mb-6"
          />
        </>
      }
      emptyEditor={<EmptyState bare icon={<FileText />} title={$t("library.files-page.nothingHereYet")} description={$t("library.files-page.createAWorkspaceOrAddA")} />}
    />
  );
}
