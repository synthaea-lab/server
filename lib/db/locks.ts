import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db";

/**
 * What a transaction needs that the query builder has no call for: an advisory lock and a time
 * limit. The `sql` fragments the move from Prisma allows outside a query, kept here so every
 * module takes them the same way.
 *
 * A lock is `(key, hashtext(name))`: `key` is a fixed number of the module that takes it, so two
 * modules never contend for the same name, and `name` says what is locked (a tenant, a channel).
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
 * Takes the transaction-scoped advisory lock `(key, hashtext(name))`, waiting while another
 * transaction holds it. Released when the transaction ends, a crash included. A wait longer than
 * the transaction's time limit (`limitTransactionTime`) fails the statement, and the transaction.
 */
export async function takeTransactionLock(tx: Tx, key: number, name: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${key}::int, hashtext(${name}))`);
}

/**
 * Bounds the transaction by `ms`, the limit Prisma's interactive transactions took as `timeout`:
 * a statement running past it fails, and so does a transaction left idle past it between two
 * statements (the server waiting on something else while it holds a lock). Either ends the
 * transaction and releases its locks.
 */
export async function limitTransactionTime(tx: Tx, ms: number): Promise<void> {
  if (!Number.isInteger(ms) || ms <= 0) throw new RangeError(`a transaction time limit is a positive number of ms, not ${ms}`);
  const limit = `${ms}ms`;
  await tx.execute(
    sql`select set_config('statement_timeout', ${limit}, true), set_config('idle_in_transaction_session_timeout', ${limit}, true)`
  );
}
