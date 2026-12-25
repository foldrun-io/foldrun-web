// One support case: what both sides wrote, the answer box, and what the case is.

import { requestLocale } from "@/server/locale";
import { $el, $rich, $t } from "@/i18n";
import { notFound } from "next/navigation";
import Link from "@foldrun/ui/react/link";
import { Paperclip } from "lucide-react";
import { Card, Page, PageHeader } from "@foldrun/ui/react/page";
import { Email } from "@/components/email";
import { LocalTime } from "@/components/local-time";
import { CaseReply, CaseState } from "@/components/support-cases";
import { fmtBytes } from "@/components/step-io-model";
import { CASE_CATEGORY_LABEL, labelOf } from "@/components/value-labels";
import { CaseError, readCase } from "@/platform/support-cases";
import { limits, listTitle, pageViewer, SeverityChip, StatusChip } from "../shared";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  await requestLocale();
  return { title: listTitle() };
}

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="space-y-0.5">
    <dt className="text-xs text-fg-muted">{label}</dt>
    <dd className="min-w-0 text-sm text-fg [overflow-wrap:anywhere]">{children}</dd>
  </div>
);

export default async function SupportCasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tenant?: string }> }) {
  await requestLocale();
  const [{ id }, { tenant }] = await Promise.all([params, searchParams]);
  const { who, writes } = await pageViewer();
  const { case: c, messages } = await readCase(who, id).catch((err) => { if (err instanceof CaseError) notFound(); throw err; });
  const closed = c.status === "closed";
  return (
    <Page>
      <p className="mb-2 text-sm"><Link href={`/dashboard/help/cases${tenant ? `?tenant=${encodeURIComponent(tenant)}` : ""}`} className="text-fg-muted hover:text-fg hover:underline">{listTitle()}</Link></p>
      <PageHeader title={<bdi className="[overflow-wrap:anywhere]">{c.subject}</bdi>} actions={writes ? <CaseState tenant={who.tenant} id={c.id} closed={closed} /> : undefined} />
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="order-2 min-w-0 space-y-4 lg:order-1">
          {messages.map((m) => (
            <Card key={m.id} className={m.from === "support" ? "bg-sunken p-4" : "p-4"}>
              <p className="mb-2 flex flex-wrap items-center gap-x-2 text-sm">
                <span className="font-medium text-fg">{m.from === "support" ? $t("help.cases.support") : m.author ? <Email value={m.author} /> : $t("help.cases.aKey")}</span>
                <span className="text-xs text-fg-muted"><LocalTime iso={m.createdAt} /></span>
              </p>
              <p dir="auto" className="whitespace-pre-wrap text-sm text-fg-secondary [overflow-wrap:anywhere]">{m.body}</p>
              {m.files.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {m.files.map((f) => (
                    <li key={f.id} className="max-w-full">
                      <a href={`/v1/support-cases/${c.id}/files/${f.id}`} download={f.name} className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-md border border-line px-2 text-[13px] text-fg-secondary hover:border-line-strong hover:text-fg">
                        <Paperclip className="size-3.5 shrink-0" aria-hidden />
                        <span className="sr-only">{$t("help.cases.download")}</span>
                        <bdi className="truncate">{f.name}</bdi>
                        <span className="shrink-0 text-xs text-fg-muted">{fmtBytes(f.size)}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ))}
          {writes && <CaseReply tenant={who.tenant} id={c.id} closed={closed} limits={limits} />}
        </div>
        <Card className="order-1 p-4 lg:order-2">
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-1">
            <Row label={$t("help.cases.number")}><bdi dir="ltr">#{c.number}</bdi></Row>
            <Row label={$t("help.cases.status")}><StatusChip status={c.status} /></Row>
            {c.answerDueAt && <Row label={$t("help.cases.firstAnswer")}>{$rich("help.cases.by", { time: $el(<LocalTime iso={c.answerDueAt} />) })}</Row>}
            {c.solved !== null && <Row label={$t("help.cases.wasSolved")}>{c.solved ? $t("help.cases.solvedYes") : $t("help.cases.solvedNo")}</Row>}
            <Row label={$t("help.cases.severity")}><SeverityChip severity={c.severity} /></Row>
            <Row label={$t("help.cases.category")}>{labelOf(CASE_CATEGORY_LABEL, c.category)}</Row>
            <Row label={$t("help.cases.openedBy")}>{c.openedBy ? <Email value={c.openedBy} /> : $t("help.cases.aKey")}</Row>
            <Row label={$t("help.cases.opened")}><LocalTime iso={c.createdAt} /></Row>
          </dl>
        </Card>
      </div>
    </Page>
  );
}
