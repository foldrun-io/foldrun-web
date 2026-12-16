import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Button } from "@foldrun/ui/react/button";
import Link from "@foldrun/ui/react/link";
import { Callout, SectionTitle } from "@foldrun/ui/react/page";
import { DataTable } from "@foldrun/ui/react/table";
import { BatchError, batchView, cancelBatch, getBatch, listBatches } from "@/platform/message-batches";
import { batchViewer } from "@/server/batch-viewer";
import { LocalTime } from "@/components/local-time";
import { periodQuery } from "@/components/usage-format";
import { BATCH_STATUS_LABEL } from "@/components/value-labels";
import { $t } from "@/i18n";

type Batch = ReturnType<typeof batchView>;
const time = (value: Date | null) => value ? <LocalTime iso={value.toISOString()} /> : "—";

function BatchTable({ batches, list }: { batches: Batch[]; list?: string }) {
  return <DataTable
    empty={$t("usage.batches.empty")}
    columns={[
      { label: $t("usage.batches.batch") }, { label: $t("usage.batches.status") },
      { label: $t("usage.batches.processing") }, { label: $t("usage.batches.succeeded") },
      { label: $t("usage.batches.errored") }, { label: $t("usage.batches.canceled") }, { label: $t("usage.batches.expired") },
      { label: $t("usage.batches.created") }, { label: $t("usage.batches.ended") }, { label: $t("usage.batches.expires") },
    ]}
    rows={batches.map(b => ({
      key: b.id, href: list && `${list}&batch=${encodeURIComponent(b.id)}`,
      cells: [b.id, BATCH_STATUS_LABEL[b.processing_status], b.request_counts.processing, b.request_counts.succeeded,
        b.request_counts.errored, b.request_counts.canceled, b.request_counts.expired, time(b.created_at), time(b.ended_at), time(b.expires_at)],
    }))}
  />;
}

function missingBatch(error: unknown) {
  if (error instanceof BatchError && error.status === 404) return null;
  throw error;
}

export async function BatchesTab({ tenant, batch, after, from, to }: {
  tenant: string; batch?: string; after?: string; from?: string; to?: string;
}) {
  const viewer = await batchViewer(tenant);
  if (!viewer) return <Callout tone="warning">{$t("usage.batches.access")}</Callout>;
  const list = periodQuery(tenant, "batches", from, to);
  const back = <Link className="underline" href={list}>{$t("usage.batches.back")}</Link>;
  const unavailable = <><Callout tone="warning" className="mb-4">{$t("usage.batches.unavailable")}</Callout>{back}</>;
  if (!batch) {
    const q = new URLSearchParams();
    if (after) q.set("after_id", after);
    const page = await listBatches(tenant, q, "").catch(missingBatch);
    if (!page) return unavailable;
    return <>
      <SectionTitle title={$t("usage.batches.title")} description={$t("usage.batches.pricing")} />
      <BatchTable batches={page.data} list={list} />
      <div className="mt-4 flex gap-4">
        {after && back}
        {page.has_more && page.last_id && <Link className="underline" href={`${list}&after=${encodeURIComponent(page.last_id)}`}>{$t("usage.batches.older")}</Link>}
      </div>
    </>;
  }
  const record = await getBatch(tenant, batch).catch(missingBatch);
  if (!record) return unavailable;
  const b = batchView(record, "");
  const id = b.id;
  async function cancel() {
    "use server";
    if (!(await batchViewer(tenant))?.mayCancel) redirect(list);
    try {
      await cancelBatch(tenant, id);
    } catch (err) {
      // The workers may have ended the batch between render and submit.
      if (err instanceof BatchError && err.status === 404) redirect(list);
      if (!(err instanceof BatchError && err.status === 400)) throw err;
    }
    revalidatePath("/dashboard/usage");
  }
  return <>
    {back}
    <SectionTitle title={$t("usage.batches.detail")} />
    <BatchTable batches={[b]} />
    {b.cancel_initiated_at && <p className="mt-2 text-sm text-fg-muted">{$t("usage.batches.cancelInitiated")} {time(b.cancel_initiated_at)}</p>}
    {b.archived_at && <p className="mt-2 text-sm text-fg-muted">{$t("usage.batches.archived")} {time(b.archived_at)}</p>}
    <div className="mt-4 flex gap-3">
      {b.processing_status === "in_progress" && viewer.mayCancel && <form action={cancel}>
        <Button type="submit" variant="secondary">{$t("usage.batches.cancel")}</Button>
      </form>}
      {b.results_url && <Button asChild variant="secondary"><Link download prefetch={false} href={`/dashboard/usage/batches/${encodeURIComponent(b.id)}/results?tenant=${encodeURIComponent(tenant)}`}>{$t("usage.batches.download")}</Link></Button>}
    </div>
  </>;
}
