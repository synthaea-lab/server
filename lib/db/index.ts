import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";
import * as relations from "@/lib/db/relations";

/**
 * The server's database client, for Drizzle. Server only: the middleware runs on the Edge runtime
 * and never imports this. During the move from Prisma both clients run on the same database; a
 * module is moved whole, so that a transaction never spans the two.
 *
 * One pool per process. Next's dev server re-evaluates modules on every change, so the pool is
 * kept on `globalThis` there instead of opening a new one each time.
 */

const fullSchema = { ...schema, ...relations };

export type Db = NodePgDatabase<typeof fullSchema>;

/** A transaction of `db`: what a store function takes when it must run inside its caller's transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** What a store function takes when it can run alone or inside its caller's transaction. */
export type Executor = Db | Tx;

const cache = globalThis as unknown as { synthaeaPool?: Pool };

function pool(): Pool {
  cache.synthaeaPool ??= new Pool({ connectionString: process.env.DATABASE_URL });
  return cache.synthaeaPool;
}

export const db: Db = drizzle(pool(), { schema: fullSchema });
