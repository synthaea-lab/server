import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db";

/**
 * What a transaction needs that the query builder has no call for: an advisory lock and a time
 * limit. The two `sql` fragments the move from Prisma allows outside a query, kept here so every
 * module takes them the same way.
 */

/**
 * Takes the transaction-scoped advisory lock `(key, hashtext(name))` without waiting; false when
 * another transaction holds it. Released when the transaction ends, a crash included. `key` is
 * cast to int: the two-argument `pg_try_advisory_xact_lock` exists only as (int4, int4).
 */
export async function tryTransactionLock(tx: Tx, key: number, name: string): Promise<boolean> {
  const result = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${key}::int, hashtext(${name})) as locked`);
  return result.rows[0]?.locked === true;
}

/**
 * Bounds every statement of the transaction to `ms`: the limit Prisma's interactive transactions
 * took as `timeout`. A statement past it fails, and the transaction with it.
 */
export async function limitTransactionTime(tx: Tx, ms: number): Promise<void> {
  if (!Number.isInteger(ms) || ms <= 0) throw new RangeError(`a transaction time limit is a positive number of ms, not ${ms}`);
  await tx.execute(sql`select set_config('statement_timeout', ${`${ms}ms`}, true)`);
}
