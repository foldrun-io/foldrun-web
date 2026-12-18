import { pendingMoves, moveStatus, saveMove, type MoveNotice, type MoveOffer } from "@/platform/project-move-offers";
import { BRAND_NAMES, installMailFor, teamBrand } from "@/platform/team-brand";
import { sendMail } from "@/lib/mail";
import { audit } from "@/server/audit";
import { brandOrigin } from "@/server/brand";
import { localeForHost } from "@/server/locale-host";
import { sessionMac } from "@/server/session-mac";
import { listMembers, standingOf, verifiedOwnerOrganizations } from "@/server/users";
import { managesOrganization } from "@/server/project-move";
import { projectMoveOffersEnabled, resolveMoveDestination } from "@/server/project-move-offers";

type Action = Exclude<MoveNotice["action"], "requested">;
const messages = {
  en: {
    offer: (brand, project, source) => [`Project move offer on ${brand}`, `The organization “${source}” offered to move the project “${project}” to your organization. Sign in and open Inbox in the receiving organization to review the offer within seven days.`],
    ambiguous: (brand) => [`Which organization should receive a project on ${brand}?`, "Someone used your email for a project move. You own several organizations. Give the sender the exact organization ID you want them to use."],
    accept: (brand, project) => [`Project move accepted on ${brand}`, `The offer for “${project}” was accepted and is awaiting the move.`],
    decline: (brand, project) => [`Project move declined on ${brand}`, `The offer for “${project}” was declined.`],
    cancel: (brand, project) => [`Project move cancelled on ${brand}`, `The offer for “${project}” was cancelled.`],
    propose_name: (brand, project) => [`Project name proposed on ${brand}`, `A new name was proposed for “${project}”. Open Inbox to review and confirm it.`],
    confirm_name: (brand, project) => [`Project name confirmed on ${brand}`, `The proposed name for “${project}” was confirmed. The receiving organization can now review and accept the offer.`],
  },
  fa: {
    offer: (brand, project, source) => [`پیشنهاد انتقال پروژه در ${brand}`, `سازمان «${source}» پیشنهاد داده است پروژهٔ «${project}» را به سازمان شما منتقل کند. وارد شوید و تا هفت روز پیشنهاد را در صندوق ورودی سازمان دریافت‌کننده بررسی کنید.`],
    ambiguous: (brand) => [`کدام سازمان باید پروژه را در ${brand} دریافت کند؟`, "فردی برای انتقال یک پروژه از نشانی ایمیل شما استفاده کرده است. شما مالک چند سازمان هستید. شناسهٔ دقیق سازمان موردنظرتان را به فرستنده بدهید."],
    accept: (brand, project) => [`پذیرش انتقال پروژه در ${brand}`, `پیشنهاد انتقال پروژهٔ «${project}» پذیرفته شد و در انتظار انتقال است.`],
    decline: (brand, project) => [`رد انتقال پروژه در ${brand}`, `پیشنهاد انتقال پروژهٔ «${project}» رد شد.`],
    cancel: (brand, project) => [`لغو انتقال پروژه در ${brand}`, `پیشنهاد انتقال پروژهٔ «${project}» لغو شد.`],
    propose_name: (brand, project) => [`پیشنهاد نام پروژه در ${brand}`, `نام تازه‌ای برای پروژهٔ «${project}» پیشنهاد شد. برای بررسی و تأیید به صندوق ورودی بروید.`],
    confirm_name: (brand, project) => [`تأیید نام پروژه در ${brand}`, `نام پیشنهادی پروژهٔ «${project}» تأیید شد. اکنون سازمان دریافت‌کننده می‌تواند پیشنهاد را بررسی کند و بپذیرد.`],
  },
} satisfies Record<"en" | "fa", Record<Action, (brand: string, project: string, source: string) => [string, string]>>;

async function recipients(move: MoveOffer, notice: MoveNotice) {
  if (notice.action === "ambiguous") {
    const email = notice.email!;
    if ((await verifiedOwnerOrganizations(email)).length < 2) return [];
    return [email];
  }
  if (notice.action === "offer" || notice.action === "confirm_name") {
    if (!move.target) return [];
    const eligible = (await listMembers(move.target))
      .filter((member) => member.owner || (member.role === "admin" && member.workspaces === null));
    const verified = await Promise.all(eligible.map(async (member) => {
      const standing = await standingOf(move.target!, member.id);
      return managesOrganization(standing) && standing?.person.emailVerifiedAt ? standing.person.email : null;
    }));
    return [...new Set(verified.filter((address) => address !== null))];
  }
  const sender = await standingOf(move.source, move.sourceActor);
  return managesOrganization(sender) && sender?.stay === move.sourceStay && sender.person.emailVerifiedAt ? [sender.person.email] : [];
}

async function mailNotice(move: MoveOffer, notice: MoveNotice) {
  if (notice.action === "requested") return true;
  if ((notice.action === "offer" || notice.action === "ambiguous") && moveStatus(move) !== "requested") return true;
  if (Date.now() - notice.at > 12 * 3_600_000) return true;
  const destinationNotice = notice.action === "offer" || notice.action === "confirm_name";
  if (destinationNotice && !move.target) return true;
  const brand = await teamBrand(destinationNotice ? move.target! : move.source);
  // Destination mail uses the install's sender so the source cannot inspect it.
  const mail = installMailFor(brand);
  if (!mail) return true;
  const origin = brandOrigin(brand);
  const locale = brand === "cloudagent" ? "fa" : localeForHost(origin ? new URL(origin).host : null, null);
  const render = messages[locale][notice.action] as (b: string, p: string, s: string) => [string, string];
  const [subject, body] = render(BRAND_NAMES[brand], move.project, move.source);
  const link = origin && notice.action !== "ambiguous"
    ? `${origin}/login?next=${encodeURIComponent(`/dashboard/inbox?move=${move.id}`)}` : null;
  for (const to of await recipients(move, notice)) {
    const dedup = notice.action === "ambiguous" ? [brand, to, Math.floor(notice.at / 86_400_000)] : [move.id, notice.event, to];
    const result = await sendMail({
      tenant: move.source, to, mail, subject, text: link ? `${body}\n\n${link}\n` : `${body}\n`,
      category: "invites", platformAllowance: "project-moves", face: null,
      idempotency: { key: `project-move-${sessionMac(JSON.stringify(dedup))}`, createdAt: notice.at },
    });
    if (!result.ok) return false;
  }
  return true;
}

let delivering = false;
export async function deliverProjectMoveNotices() {
  if (delivering || !projectMoveOffersEnabled()) return;
  delivering = true;
  try {
    for (let move of await pendingMoves()) {
      if (move.to && move.notices[0]?.action !== "requested") {
        const resolved = moveStatus(move) === "requested" ? await resolveMoveDestination(move.source, move.to) : {};
        const action = resolved.target ? "offer" : resolved.ambiguous ? "ambiguous" : null;
        const notices = action ? [...move.notices, {
          action, actor: move.sourceActor, event: move.revision + 1, at: Date.now(), email: resolved.ambiguous,
        } satisfies MoveNotice] : move.notices;
        const resolvedMove = await saveMove(move, { to: undefined, target: resolved.target, notices });
        if (!resolvedMove) continue;
        move = resolvedMove;
      }
      const [notice, ...later] = move.notices;
      if (!notice || (notice.retryAt ?? 0) > Date.now()) continue;
      if (notice.action !== "requested") {
        // Claim the mail before calling the provider. Its idempotency key also
        // covers a crash after delivery but before this notice is removed.
        const claim = await saveMove(move, { notices: [{ ...notice, retryAt: Date.now() + 120_000 }, ...later] });
        if (!claim || !await mailNotice(claim, notice)) continue;
        move = claim;
      }
      if (!await saveMove(move, { notices: later })) continue;
      const auditTenant = notice.action === "offer" ? move.target : move.source;
      if (notice.action !== "ambiguous") {
        const request = notice.action === "requested" || notice.action === "offer";
        const tenants = new Set([auditTenant, ...(!request && move.target ? [move.target] : [])]);
        for (const tenant of tenants) await audit(request ? "project_move.requested" : "project_move.decision", {
          tenant, actor: notice.actor, subject: move.project, detail: { moveId: move.id, ...(request ? {} : { action: notice.action }) },
        });
      }
    }
  } finally {
    delivering = false;
  }
}
