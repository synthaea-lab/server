import { defineConfig } from "drizzle-kit";

/**
 * Drizzle's migrations: generated from `lib/db/schema.ts` into `drizzle/` (`npm run db:generate`),
 * applied in order by `npm run db:migrate`. Every environment, CI and tests included, gets its
 * schema from these files.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
