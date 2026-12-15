import { $t } from "@/i18n";
import { requestLocale } from "@/server/locale";
import { SegmentLoading } from "@/components/segment-states";

// Async, like every page: without the locale read this fell back to English inside a Persian page
// ("در حال بارگذاری Usage…" on CloudAgent, 15 Dec 2026).
export default async function Loading() {
  await requestLocale();
  return <SegmentLoading label={$t("usage.loading.usage")} />;
}
