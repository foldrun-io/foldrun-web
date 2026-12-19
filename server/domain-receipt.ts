import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "@/lib/paths.ts";
import { and, databaseEnabled, eq, schema, sql, tx, type Db } from "@/platform/orm";
import { accountNameRetired, retiredNameError } from "@/platform/retired-names";
import { commitDataFiles, withDataLock, type FileWrites } from "@/platform/data-lock";
import { IDEMPOTENCY_TTL_SEC, requestReceipts } from "./idempotency.ts";

interface Receipt<T> { fp: string; until: number; value: T }
export interface Mutation { on?: Db; writes?: FileWrites }
export async function domainMutation<T>(
  req: Request, tenant: string, make: (mutation: Mutation) => Promise<T>, redact: (v: T) => T,
): Promise<{ value: T; replay: boolean }> {
  const key = requestReceipts.get(req);
  const run = async (mutation: Mutation) => {
    const { on, writes } = mutation;
    if (!on && accountNameRetired(tenant)) throw retiredNameError(tenant);
    const file = key && ".http-receipts/" + key.id + ".json";
    const table = schema.platformMarks;
    let prior: Receipt<T> | undefined;
    if (key && file) {
      if (on) {
        await on.execute(sql`select pg_advisory_xact_lock(hashtext(${"http-request:" + key.id}))`);
        const [r] = await on.select().from(table).where(and(eq(table.tenant, tenant), eq(table.kind, "http-receipt"), eq(table.key, key.id)));
        prior = r?.data as Receipt<T> | undefined;
      } else {
        try { prior = JSON.parse(fs.readFileSync(path.join(dataRoot(), file), "utf8")); }
        catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
      }
      if (prior && prior.until > Date.now()) {
        if (prior.fp !== key.fp) {
          key.conflict = true;
          throw Object.assign(new Error("This Idempotency-Key was already used with a different request body"), { status: 422 });
        }
        return { value: prior.value, replay: true };
      }
    }
    const value = await make(mutation);
    if (key && file) {
      const data = { tenant, value: redact(value), fp: key.fp, until: Date.now() + IDEMPOTENCY_TTL_SEC * 1000 };
      if (on) await on.insert(table).values({ tenant, kind: "http-receipt", key: key.id, data }).onConflictDoUpdate({
        target: [table.tenant, table.kind, table.key], set: { data, updatedAt: new Date() },
      });
      else writes!.set(file, JSON.stringify(data));
    }
    if (writes) commitDataFiles(writes);
    return { value, replay: false };
  };
  return databaseEnabled() ? tx(on => run({ on })) : withDataLock(() => run({ writes: new Map() }));
}
