// Test setup - runs before all tests
import path from "node:path";
import { config } from "dotenv";
import { expect } from "vitest";

/**
 * A unit test has no database: it points at an address nothing listens on, so a module that
 * reaches the database without its client mocked fails at once instead of writing to whatever
 * database `.env.test` names (found while moving modules to Drizzle: a unit run sent a real insert
 * to the integration database). Set before `.env.test` is read, which does not override it.
 */
const UNIT_TESTS = `${path.sep}tests${path.sep}unit${path.sep}`;
if (expect.getState().testPath?.includes(UNIT_TESTS)) {
  process.env.DATABASE_URL = "postgresql://unit-tests-have-no-database@127.0.0.1:9/none";
}

// Load test environment variables
config({ path: ".env.test" });

// Set default test environment variables if not present
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://synthaea:synthaea_test@localhost:5433/synthaea_test";

process.env.BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET || "test_secret_for_testing_only";

process.env.CRON_SECRET =
  process.env.CRON_SECRET || "test_cron_secret";

// Set NODE_ENV for tests
(process.env as { NODE_ENV: string }).NODE_ENV = "test";
