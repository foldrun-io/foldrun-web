import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "@/lib/paths";
import { and, databaseEnabled, eq, ormRequired, schema, sql, tx } from "@/platform/orm";
import type { RestoreRequest } from "@/platform/backups";
import { commitDataFiles, withDataLock } from "@/platform/data-lock";
import { platformAccount } from "@/platform/admin";
import { sendRestoreRequestNotice } from "./email";
import { ownerOf } from "./users";
import { domainMutation } from "./domain-receipt";

const kind = "restore-mail";
const log = "restore-requests.jsonl";
const outbox = ".restore-mail.json";
function contents(name: string, fallback: string): string {
  try { return fs.readFileSync(path.join(dataRoot(), name), "utf8"); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
}
type OutboxItem = RestoreRequest & { claim?: string; claimUntil?: number };
const fileNotices = (): OutboxItem[] => JSON.parse(contents(outbox, "[]"));

export function recordRestore(req: Request, input: Omit<RestoreRequest, "id" | "at" | "status" | "notified">) {
  return domainMutation(req, input.tenant, async ({ on, writes }) => {
    const row: RestoreRequest = { ...input, id: "rr_" + crypto.randomBytes(8).toString("hex"), at: new Date().toISOString(), status: "requested", notified: false };
    if (on) {
      await on.insert(schema.restoreRequests).values({ ...row, at: new Date(row.at) });
      await on.insert(schema.platformMarks).values({ tenant: row.tenant, kind, key: row.id, data: row });
    } else {
      writes!.set(log, contents(log, "") + JSON.stringify(row) + "\n");
      writes!.set(outbox, JSON.stringify([...fileNotices(), row]));
    }
    return row;
  }, row => row);
}

const noticeKey = (request: RestoreRequest) => and(
  eq(schema.platformMarks.tenant, request.tenant), eq(schema.platformMarks.kind, kind), eq(schema.platformMarks.key, request.id),
);

export async function claimRestoreNotice(request: RestoreRequest): Promise<string | null> {
  const claim = crypto.randomUUID();
  const claimMs = 60_000;
  if (databaseEnabled()) {
    const table = schema.platformMarks;
    const rows = await ormRequired().update(table).set({
      data: sql`${table.data} || jsonb_build_object('claim', ${claim}::text, 'claimUntil', extract(epoch from now()) * 1000 + ${claimMs}::int)`,
    }).where(and(noticeKey(request), sql`coalesce((${table.data}->>'claimUntil')::numeric, 0) <= extract(epoch from now()) * 1000`)).returning({ key: table.key });
    return rows.length ? claim : null;
  }
  return withDataLock(() => {
    const rows = fileNotices();
    const row = rows.find(r => r.id === request.id && r.tenant === request.tenant);
    if (!row || (row.claimUntil ?? 0) > Date.now()) return null;
    Object.assign(row, { claim, claimUntil: Date.now() + claimMs });
    commitDataFiles(new Map([[outbox, JSON.stringify(rows)]]));
    return claim;
  });
}

export async function deliverRestoreNotice(request: RestoreRequest) {
  const claim = await claimRestoreNotice(request);
  if (!claim) return restoreWasNotified(request);
  const admin = await ownerOf(platformAccount());
  if (!admin || !(await sendRestoreRequestNotice(platformAccount(), admin.email, request)).ok) return false;
  if (databaseEnabled()) await tx(async t => {
    const table = schema.platformMarks;
    const removed = await t.delete(table).where(and(noticeKey(request), sql`${table.data}->>'claim' = ${claim}`)).returning({ key: table.key });
    if (!removed.length) return;
    await t.update(schema.restoreRequests).set({ notified: true }).where(eq(schema.restoreRequests.id, request.id));
  });
  else await withDataLock(() => {
    const pending = fileNotices();
    if (!pending.some(r => r.id === request.id && r.claim === claim)) return;
    const rows = contents(log, "").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line) as RestoreRequest);
    const row = rows.find(r => r.id === request.id);
    if (row) row.notified = true;
    commitDataFiles(new Map([
      [log, rows.map(r => JSON.stringify(r) + "\n").join("")],
      [outbox, JSON.stringify(pending.filter(r => r.id !== request.id))],
    ]));
  });
  return true;
}

export async function pendingRestoreNotices() {
  if (!databaseEnabled()) return withDataLock(fileNotices);
  const table = schema.platformMarks;
  const rows = await ormRequired().select({ data: table.data }).from(table).where(eq(table.kind, kind));
  return rows.map(r => r.data as RestoreRequest);
}

export async function restoreWasNotified(request: RestoreRequest) {
  if (databaseEnabled()) {
    const table = schema.restoreRequests;
    const [row] = await ormRequired().select({ notified: table.notified }).from(table)
      .where(and(eq(table.id, request.id), eq(table.tenant, request.tenant)));
    return row?.notified ?? false;
  }
  return withDataLock(() => contents(log, "").split("\n").filter(Boolean)
    .some(line => {
      const row = JSON.parse(line) as RestoreRequest;
      return row.id === request.id && row.tenant === request.tenant && row.notified;
    }));
}
