import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "@/lib/paths";
import { and, databaseEnabled, eq, ormRequired, schema, tx } from "@/platform/orm";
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
const fileNotices = (): RestoreRequest[] => JSON.parse(contents(outbox, "[]"));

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

export async function deliverRestoreNotice(request: RestoreRequest) {
  const admin = await ownerOf(platformAccount());
  if (!admin || !(await sendRestoreRequestNotice(platformAccount(), admin.email, request)).ok) return false;
  if (databaseEnabled()) await tx(async t => {
    const table = schema.platformMarks;
    await t.update(schema.restoreRequests).set({ notified: true }).where(eq(schema.restoreRequests.id, request.id));
    await t.delete(table).where(and(eq(table.tenant, request.tenant), eq(table.kind, kind), eq(table.key, request.id)));
  });
  else await withDataLock(() => {
    const rows = contents(log, "").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line) as RestoreRequest);
    const row = rows.find(r => r.id === request.id);
    if (row) row.notified = true;
    commitDataFiles(new Map([
      [log, rows.map(r => JSON.stringify(r) + "\n").join("")],
      [outbox, JSON.stringify(fileNotices().filter(r => r.id !== request.id))],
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
