// Counts the statements a piece of code sends to Postgres (FOL-476): every
// pool query and every statement inside a transaction goes through
// pg's Client.query, so wrapping it sees them all. LISTEN/UNLISTEN, pings and
// the transaction's own BEGIN/COMMIT are not work a call asked for and are
// not counted.

import { createRequire } from "node:module";
import path from "node:path";

// The platform's own copy of pg: the one its pool is built from.
const pg = createRequire(path.resolve(import.meta.dirname, "../../foldrun-platform/package.json"))("pg") as { Client: { prototype: object } };

const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
const original = proto.query;
let seen: string[] | null = null;

proto.query = function (this: unknown, ...args: unknown[]) {
  const first = args[0];
  const text = typeof first === "string" ? first : typeof first === "object" && first !== null && "text" in first ? String((first as { text: unknown }).text) : "";
  if (seen && text && !/^\s*(BEGIN|COMMIT|ROLLBACK|LISTEN|UNLISTEN|SELECT 1\s*$|SET\s)/i.test(text)) seen.push(text.replace(/\s+/g, " ").trim());
  return original.apply(this, args);
};

/** Run `fn` and return the statements it sent, in order. */
export async function countQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
  const mine: string[] = [];
  const before = seen;
  seen = mine;
  try {
    const result = await fn();
    return { result, queries: mine };
  } finally {
    seen = before;
  }
}
