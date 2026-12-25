// Help → Support: the organization's support cases, the last changed first (the same as GET /v1/support-cases). An owner
// or admin reads every one, anyone else the ones they opened.

import { requestLocale } from "@/server/locale";
import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { LifeBuoy } from "lucide-react";
import { EmptyState, Page, PageHeader } from "@foldrun/ui/react/page";
import { Segmented } from "@foldrun/ui/react/segmented";
import { DataTable } from "@foldrun/ui/react/table";
import { withLearnMore } from "@/components/learn-more";
import { Email } from "@/components/email";
import { LocalTime } from "@/components/local-time";
import { NewCaseButton } from "@/components/support-cases";
import { CASE_CATEGORY_LABEL, CASE_STATUS_LABEL, labelOf } from "@/components/value-labels";
import { CASE_CATEGORIES, CASE_SEVERITIES, CASE_STATUSES, listCases, type CaseStatus } from "@/platform/support-cases";
import { caseHref, limits, listTitle, pageViewer, SeverityChip, StatusChip } from "./shared";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  await requestLocale();
  return { title: listTitle() };
}

export default async function SupportCasesPage({ searchParams }: { searchParams: Promise<{ tenant?: string; status?: string; before?: string }> }) {
  await requestLocale();
  const { tenant, status: asked, before } = await searchParams;
  const { who, writes } = await pageViewer();
  const status = CASE_STATUSES.includes(asked as CaseStatus) ? (asked as CaseStatus) : undefined;
  const { cases, more } = await listCases(who, { ...(status ? { status } : {}), ...(before ? { before } : {}) });
  const href = (over: { status?: string; before?: string }) => {
    const p = new URLSearchParams(Object.entries({ tenant, status, ...over }).filter(([, v]) => v) as [string, string][]).toString();
    return `/dashboard/help/cases${p ? `?${p}` : ""}`;
  };
  const add = writes ? <NewCaseButton tenant={who.tenant} limits={limits} categories={[...CASE_CATEGORIES]} severities={[...CASE_SEVERITIES]} /> : undefined;
  const last = cases.at(-1);
  return (
    <Page>
      <PageHeader title={listTitle()} description={withLearnMore($t("help.cases.line"), "support")} actions={add} />
      <div className="mb-4">
        <Segmented label={$t("help.cases.status")} value={status ?? "all"} items={[{ key: "all", label: $t("help.cases.all"), href: href({ status: undefined, before: undefined }) }, ...CASE_STATUSES.map((s) => ({ key: s, label: labelOf(CASE_STATUS_LABEL, s), href: href({ status: s, before: undefined }) }))]} />
      </div>
      {cases.length === 0 ? (
        <EmptyState icon={<LifeBuoy />} title={status || before ? $t("help.cases.noneMatch") : $t("help.cases.none")} description={status || before ? undefined : $t("help.cases.noneLine")} />
      ) : (
        <DataTable
          minWidth="min-w-[760px]"
          columns={[{ label: $t("help.cases.subject") }, { label: $t("help.cases.status") }, { label: $t("help.cases.severity") }, { label: $t("help.cases.category") }, { label: $t("help.cases.openedBy") }, { label: $t("help.cases.changed") }]}
          rows={cases.map((c) => ({
            key: c.id,
            href: caseHref(c.id, tenant),
            cells: [
              <span key="s" className="line-clamp-2 [overflow-wrap:anywhere]"><bdi dir="ltr" className="text-fg-muted">#{c.number}</bdi> <bdi>{c.subject}</bdi></span>,
              <StatusChip key="t" status={c.status} />,
              <SeverityChip key="v" severity={c.severity} />,
              <span key="c" className="text-fg-secondary">{labelOf(CASE_CATEGORY_LABEL, c.category)}</span>,
              <span key="o" className="text-fg-secondary">{c.openedBy ? <Email value={c.openedBy} /> : $t("help.cases.aKey")}</span>,
              <span key="u" className="whitespace-nowrap text-fg-muted"><LocalTime iso={c.updatedAt} /></span>,
            ],
          }))}
        />
      )}
      <div className="mt-4 flex gap-4 text-sm">
        {before && <Link href={href({ before: undefined })} className="hover:underline">{$t("help.cases.newest")}</Link>}
        {more && last && <Link href={href({ before: last.id })} className="hover:underline">{$t("help.cases.older")}</Link>}
      </div>
    </Page>
  );
}
