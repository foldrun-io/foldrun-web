// What both support pages read: the viewer, and the limits the forms check before they send.

import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Chip, type Tone } from "@foldrun/ui/react/page";
import { $t } from "@/i18n";
import { platform } from "@/lib/platform";
import { CASE_SEVERITY_LABEL, CASE_STATUS_LABEL, labelOf } from "@/components/value-labels";
import type { CaseLimits } from "@/components/support-cases";
import { SESSION_COOKIE, viewerIdentity, viewerScope, verifySession } from "@/server/users";
import { viewerOf } from "@/server/support-cases";
import { CASE_FILE_TYPES, CASE_LIMITS, casesEnabled, type CaseViewer } from "@/platform/support-cases";

export const limits: CaseLimits = { files: CASE_LIMITS.files, fileBytes: CASE_LIMITS.fileBytes, subject: CASE_LIMITS.subject, body: CASE_LIMITS.body, types: Object.keys(CASE_FILE_TYPES) };

/** The signed-in person as a viewer of cases, and whether they may write (a support view only reads). */
export async function pageViewer(): Promise<{ who: CaseViewer; writes: boolean }> {
  const me = await viewerIdentity();
  if (platform.edition() !== "hosted" || !casesEnabled() || !me?.role) notFound();
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  return { who: viewerOf(me.tenant, { kind: "user", id: me.id, role: me.role, workspaces: await viewerScope(), name: session?.email ?? "" }), writes: !(session as { viewAs?: unknown } | null)?.viewAs };
}

const STATUS_TONE: Record<string, Tone> = { open: "info", pending: "warn", closed: "default" };
export const StatusChip = ({ status }: { status: string }) => <Chip tone={STATUS_TONE[status]}>{labelOf(CASE_STATUS_LABEL, status)}</Chip>;
export const SeverityChip = ({ severity }: { severity: string }) => <Chip tone={severity === "urgent" ? "bad" : severity === "high" ? "warn" : "default"}>{labelOf(CASE_SEVERITY_LABEL, severity)}</Chip>;
export const caseHref = (id: string, tenant?: string) => `/dashboard/help/cases/${id}${tenant && tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}`;
export const listTitle = () => $t("help.cases.title");
