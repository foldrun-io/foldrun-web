import { redirect } from "next/navigation";
import { movedTriggersTab } from "@/components/nav-model";
import { requestLocale } from "@/server/locale";

export default async function TriggersPage({ params, searchParams }: {
  params: Promise<{ workspace: string }>;
  searchParams: Promise<{ tenant?: string; since?: string; tab?: string; q?: string; page?: string }>;
}) {
  await requestLocale();
  const { workspace } = await params;
  redirect(movedTriggersTab(workspace, await searchParams));
}
