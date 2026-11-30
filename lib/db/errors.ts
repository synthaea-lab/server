/**
 * The PostgreSQL errors a module answers instead of failing on, read from what Drizzle throws (it
 * wraps the driver's error; the SQLSTATE is on its `cause`). These replace Prisma's P2002 and
 * P2003 as each module moves.
 */

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

function sqlState(error: unknown): string | undefined {
  for (let current: unknown = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/** A unique constraint refused the write (Prisma's P2002). */
export function isUniqueViolation(error: unknown): boolean {
  return sqlState(error) === UNIQUE_VIOLATION;
}

/** A foreign key refused the write: the row it points to is gone (Prisma's P2003). */
export function isForeignKeyViolation(error: unknown): boolean {
  return sqlState(error) === FOREIGN_KEY_VIOLATION;
}

/**
 * A `LIKE`/`ILIKE` pattern matching `text` anywhere, with `%`, `_` and `\` in it matched as
 * themselves: Prisma's `contains` (with `mode: "insensitive"` when used with `ilike`).
 */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
