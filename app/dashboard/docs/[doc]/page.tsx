// One doc, rendered from the repo's own docs/*.md.
//
// Same files, same words, no second copy to drift. Read per request (since
// 28 Oct 2026, for the CSP nonce): the markdown ships in the image and
// changes only when a deploy does.

import { $t } from "@/i18n";
import fs from "node:fs";
import path from "node:path";
import { notFound, permanentRedirect } from "next/navigation";
import { Page, PageHeader, Card } from "@foldrun/ui/react/page";
import { Markdown } from "@/components/markdown";
import { withoutBuildOnly } from "@/components/doc-body";
import { allDocs, docsDir, docTitle, docSummary, withoutBrandMarks } from "@/docs-index";

import { requestBrand, requestLocale } from "@/server/locale";
import { sendToBrandDocs } from "@/server/brand";
// Per request, not prerendered (28 Oct 2026): the enforced CSP's nonce is
// minted per request, and a static page cannot carry one. The markdown ships
// in the image beside the app for this (foldrun-infra Dockerfile).
export const dynamic = "force-dynamic";

export default async function DocPage({ params }: { params: Promise<{ doc: string }> }) {
  const locale = await requestLocale();
  const { doc } = await params;
  if (doc === "team-and-access" || doc === "workspaces") {
    permanentRedirect(`/dashboard/docs/${doc === "team-and-access" ? "organization-and-access" : "projects"}`);
  }
  // The slug indexes a known list and is never joined from the request, so a
  // crafted `doc` cannot walk out of docs/.
  // CloudAgent's docs site may hold pages this copy lacks (brands/cloudagent/):
  // a plain slug goes there first; the file list guards only what is read here.
  if (/^[a-z0-9][a-z0-9-]*$/.test(doc)) await sendToBrandDocs(doc);
  if (!allDocs().includes(doc)) notFound();

  // In Persian, the Persian page where there is one (the .ir docs' own
  // copy, brands/cloudagent/fa); English otherwise.
  // CloudAgent's Persian copy, on CloudAgent (it names that brand), and only
  // when it is published as the English page is (Codex).
  const faRel = path.join("brands", "cloudagent", "fa", `${doc}.md`);
  const useFa = locale === "fa" && (await requestBrand()) === "cloudagent" && publishedCopy(path.join(docsDir(), faRel));
  const rel = useFa ? faRel : `${doc}.md`;
  // The page's frontmatter and its HTML comments are for the docs build,
  // never shown: they rendered as text ("--- title: …", "<!-- Generated …").
  const marked = withoutBrandMarks(fs.readFileSync(path.join(docsDir(), rel), "utf8"));
  const raw = withoutBuildOnly(marked).trimStart();
  // The H1 becomes the page title, so rendering it again would show it twice.
  const body = raw.replace(/^#\s+.+$/m, "").trimStart();

  return (
    <Page width="narrow" className="pb-16">
      <PageHeader back={{ href: "/dashboard/docs", label: $t("docs.doc-page.docs") }} title={docTitle(raw, doc).replace(/\s*\{#[A-Za-z0-9_-]+\}\s*$/, "")} description={docSummary(raw)} />
      <Card className="p-5 sm:p-8">
        <Markdown text={body} document />
      </Card>
    </Page>
  );
}


/** A translation as the docs index treats its English page: there, and not
 *  withheld — the same rule as foldrun-docs index.ts isWithheld (draft: true,
 *  private: true, public: false, a trailing comment allowed), kept in step. */
function publishedCopy(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const raw = fs.readFileSync(file, "utf8");
  if (!raw.startsWith("---")) return true;
  const end = raw.indexOf("\n---", 3);
  if (end === -1) return true;
  const fm = raw.slice(3, end);
  return !(/^\s*(?:draft|private)\s*:\s*true\b/m.test(fm) || /^\s*public\s*:\s*false\b/m.test(fm));
}
