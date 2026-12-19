"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "@foldrun/ui/react/link";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Callout, Field, SettingsCard } from "@foldrun/ui/react/page";
import { $el, $rich, $t } from "@/i18n";
import { LocalTime } from "@/components/local-time";
import { ProjectMoveResult } from "@/components/project-move";
import { MoveDecision, MoveState, moveRequest } from "@/components/project-move-decision";
import { moveSelection } from "@/components/project-move-selection";
import type { MoveDirection } from "@/platform/project-move-offers";
import type { moveReceipt, MoveReceipt } from "@/server/project-move-offers";

type Receipt = ReturnType<typeof moveReceipt>;
type Listing = { moves: Receipt[]; nextCursor: string | null };
const EMPTY: Listing = { moves: [], nextCursor: null };

export function refreshMovingReceipt(page: Listing, receipt: Receipt): Listing {
  return { ...page, moves: page.moves.map((offer) => offer.id === receipt.id && offer.status === "moving" ? receipt : offer) };
}

function getPage(tenant: string, userId: string, direction: MoveDirection, cursor?: string) {
  const query = new URLSearchParams({ direction });
  if (cursor) query.set("cursor", cursor);
  return moveRequest<Listing>(`/v1/organization/project-moves?${query}`, tenant, userId);
}

function getDetail(tenant: string, userId: string, id: string) {
  return moveRequest<MoveReceipt>(`/v1/organization/project-moves/${encodeURIComponent(id)}`, tenant, userId);
}

export function ProjectMoveInbox({ tenant, userId, enabled, selectedId }: {
  tenant: string; userId: string; enabled: boolean; selectedId?: string;
}) {
  const [incoming, setIncoming] = useState<Listing>(EMPTY);
  const [outgoing, setOutgoing] = useState<Listing>(EMPTY);
  const [selected, setSelected] = useState<MoveReceipt | null>(null);
  const [projectName, setProjectName] = useState("");
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (direction: MoveDirection, cursor?: string) => {
    const page = await getPage(tenant, userId, direction, cursor);
    const set = direction === "incoming" ? setIncoming : setOutgoing;
    set((previous) => {
      if (!cursor) return page;
      return previous.nextCursor === cursor ? { ...page, moves: [...previous.moves, ...page.moves] } : previous;
    });
  }, [tenant, userId]);

  const selection = useMemo(() => moveSelection(
    (id) => getDetail(tenant, userId, id),
    (detail) => {
      setProjectName(detail.targetProject ?? detail.project);
      setSelected(detail);
      setFailed(false);
    },
    () => setFailed(true),
  ), [tenant, userId]);

  useEffect(() => {
    let active = true;
    void getPage(tenant, userId, "incoming").then((result) => { if (active) setIncoming(result); })
      .catch(() => { if (active) setFailed(true); });
    void getPage(tenant, userId, "outgoing").then((result) => { if (active) setOutgoing(result); })
      .catch(() => { if (active) setFailed(true); });
    if (selectedId) void selection.select(selectedId);
    return () => {
      active = false;
      selection.clear();
    };
  }, [tenant, userId, selectedId, selection]);

  const movingIds = [...incoming.moves, ...outgoing.moves].filter((offer) => offer.status === "moving").map(({ id }) => id).join(",");
  const movingId = selected?.status === "moving" ? selected.id : undefined;
  useEffect(() => {
    if (!movingIds && !movingId) return;
    let active = true;
    const timer = setInterval(() => {
      if (movingId) void selection.refresh(movingId);
      for (const id of movingIds.split(",").filter(Boolean)) {
        void getDetail(tenant, userId, id).then((receipt) => {
          if (!active) return;
          const set = receipt.direction === "incoming" ? setIncoming : setOutgoing;
          set((previous) => refreshMovingReceipt(previous, receipt));
        }).catch(() => {});
      }
    }, 5_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [movingIds, movingId, selection, tenant, userId]);

  if (!incoming.moves.length && !outgoing.moves.length && !selected && !failed) return null;
  const show = (id: string) => {
    setSelected(null);
    void selection.select(id);
  };
  const groups = [
    { direction: "incoming", title: $t("workspace.project-move.incoming"), ...incoming },
    { direction: "outgoing", title: $t("workspace.project-move.outgoing"), ...outgoing },
  ] as const;

  return (
    <SettingsCard title={$t("workspace.project-move.offers")}>
      {failed && <Callout tone="danger">{$t("workspace.project-move.inboxError")}</Callout>}
      <div className="grid gap-4 md:grid-cols-2">
        {groups.map(({ direction, title, moves, nextCursor }) => (
          <section key={direction} className="space-y-2">
            <h3 className="font-medium">{title}</h3>
            {moves.map((offer) => (
              <div key={offer.id} className="flex flex-wrap items-center gap-2">
                <Button onClick={() => show(offer.id)} aria-pressed={selected?.id === offer.id}>{offer.project}</Button>
                <MoveState offer={offer} />
              </div>
            ))}
            {nextCursor && <Button onClick={() => void load(direction, nextCursor).catch(() => setFailed(true))}>
              {$t("workspace.project-move.loadMore")}
            </Button>}
          </section>
        ))}
      </div>
      {selected && <section key={selected.id} className="mt-4 space-y-3 border-t border-line pt-4" aria-live="polite">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-medium">{selected.project}</h3>
          <MoveState offer={selected} />
        </div>
        {(selected.status === "requested" || selected.status === "awaiting_name_confirmation") && (
          <p className="text-sm text-fg-muted">{$rich("workspace.project-move.offerExpiry", { time: $el(<LocalTime iso={selected.expiresAt} />) })}</p>
        )}
        {selected.sourceOrganization && <p>{$t("workspace.project-move.sourceOrganization", { name: selected.sourceOrganization })}</p>}
        {selected.targetProject && <p>{$t("workspace.project-move.destinationName", { name: selected.targetProject })}</p>}
        {typeof selected.accessCount === "number" && (
          <p>{$t("workspace.project-move.accessCount", { count: selected.accessCount })}</p>
        )}
        {selected.executionBlocker && <Callout tone="warning">{$t("workspace.project-move.executionUnavailable")}</Callout>}
        {selected.status === "failed" && <Callout tone="danger">{$t("workspace.project-move.failedDetail")}</Callout>}
        {selected.checklist && selected.targetProject && <Callout>
          <p>{$t("workspace.project-move.setup")}</p>
          <ul className="list-disc ps-5">
            {selected.checklist.includes("secrets") && <li>{$t("workspace.project-move.checkSecrets")}</li>}
            {selected.checklist.includes("schedules") && <li>{$t("workspace.project-move.checkSchedules")}</li>}
            {selected.checklist.includes("notifications") && <li>{$t("workspace.project-move.checkNotifications")}</li>}
            {selected.checklist.includes("connections") && <li>{$t("workspace.project-move.checkConnections")}</li>}
          </ul>
          {!!selected.skillMapping?.length && <>
            <p>{$t("workspace.project-move.skillIds")}</p>
            <ul className="list-disc ps-5">
              {selected.skillMapping.map(({ from, to }) => <li key={from}><code>{from}</code> → <code>{to}</code></li>)}
            </ul>
          </>}
          <Link href={`/dashboard/${encodeURIComponent(selected.targetProject)}/settings`} className="underline">
            {$t("workspace.project-move.openTarget")}
          </Link>
        </Callout>}
        {selected.sourceUnavailable && <Callout tone="danger">{$t("workspace.project-move.sourceUnavailable")}</Callout>}
        {selected.impact && <ProjectMoveResult preview={{
          impact: selected.impact, blockers: selected.blockers ?? [], capacity: selected.capacity,
        }} />}
        {enabled && <div className="flex flex-wrap items-end gap-3">
          {(() => {
            const props = {
              tenant, userId, offer: selected, refresh: () => { void selection.refresh(selected.id); },
              onDone: () => {
                void selection.refresh(selected.id);
                void load(selected.direction).catch(() => setFailed(true));
              },
            };
            const pending = selected.status === "requested" || selected.status === "awaiting_name_confirmation";
            const version = selected.reviewVersion;
            if (selected.direction === "outgoing") return <>
              {selected.status === "awaiting_name_confirmation" && version && selected.needsNameConfirmation && (
                <MoveDecision {...props} action="confirm_name" reviewVersion={version} />
              )}
              {(pending || selected.status === "accepted") && <MoveDecision {...props} action="cancel" />}
            </>;
            if (!pending) return null;
            return <>
              {version && selected.executionAvailable && <MoveDecision {...props} action="accept" reviewVersion={version} disabled={
                selected.status !== "requested" || selected.needsNameConfirmation || !!selected.blockers?.length
                || (!selected.capacity?.projects.nameAvailable || !selected.capacity.projects.fits)
              } />}
              <MoveDecision {...props} action="decline" />
              {version && <>
                <Field label={$t("workspace.project-move.newName")} htmlFor="move-proposed-name">
                  <Input id="move-proposed-name" value={projectName} onChange={(event) => setProjectName(event.target.value)} />
                </Field>
                <MoveDecision {...props} action="propose_name" projectName={projectName.trim()} disabled={!projectName.trim()} />
              </>}
            </>;
          })()}
        </div>}
      </section>}
    </SettingsCard>
  );
}
