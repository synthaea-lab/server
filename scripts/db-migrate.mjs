#!/usr/bin/env node
/**
 * Applies the schema migrations under `drizzle/` to `DATABASE_URL`, in order (`npm run db:migrate`).
 *
 * A database built before the migrations existed (by `prisma db push`) already holds the baseline
 * schema: its tables are adopted, the baseline recorded as applied, instead of created again. It
 * is adopted only when it has the newest object of the schema the baseline was taken from, so an
 * older database is refused with what to run first, never marked current while it is not.
 *
 * DDL and bookkeeping only, which is why this one file speaks SQL: it creates the migrations table
 * the way Drizzle's migrator does, before handing over to it.
 */
import process from "node:process";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";

const MIGRATIONS_FOLDER = "drizzle";
/** The newest schema object the baseline holds: a database without it predates the baseline. */
const BASELINE_MARKER = "public.detections_tenant_id_updated_at_idx";

async function adoptPrismaBuiltDatabase(pool, baseline) {
  const { rows } = await pool.query(
    `select to_regclass('public.tenants') is not null as built,
            to_regclass($1) is not null as current,
            to_regclass('drizzle.__drizzle_migrations') is not null as tracked`,
    [BASELINE_MARKER]
  );
  const { built, current, tracked } = rows[0];
  if (!built) return "empty";
  if (tracked) {
    const recorded = await pool.query("select count(*)::int as n from drizzle.__drizzle_migrations");
    if (recorded.rows[0].n > 0) return "tracked";
  }
  if (!current) {
    throw new Error(
      "This database predates the baseline migration: bring it up to date once with `npx prisma db push` from server commit 9874096 (the last with a Prisma schema), then run db:migrate again."
    );
  }
  await pool.query("create schema if not exists drizzle");
  await pool.query(
    "create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)"
  );
  await pool.query("insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)", [baseline.hash, baseline.folderMillis]);
  return "adopted";
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const [baseline] = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
    const state = await adoptPrismaBuiltDatabase(pool, baseline);
    if (state === "adopted") console.log("db:migrate: adopted a database built by prisma db push; baseline recorded as applied");
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
    console.log("db:migrate: schema is current");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(`db:migrate: ${error.message}`);
  process.exit(1);
});
