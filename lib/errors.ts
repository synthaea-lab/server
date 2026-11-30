/**
 * Narrowing for the errors a `catch` receives as `unknown`, so a module reads what it needs from
 * an error through a named guard instead of an unchecked cast. Node's own errors (a failed
 * `readFile`, `readdir`, `unlink`) are `Error`s carrying a string `code` such as `ENOENT`.
 *
 * PostgreSQL errors Drizzle throws have their own home in [`lib/db/errors.ts`](./db/errors.ts),
 * read by their SQLSTATE; this module is for everything else.
 */

/** A Node system error: an `Error` carrying a string `code` (`ENOENT`, `EACCES`, …). */
export function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}

/** The file or directory a read names does not exist (`ENOENT`). */
export function isFileNotFound(error: unknown): boolean {
  return isErrnoException(error) && error.code === "ENOENT";
}

/** An error's message, or its string form when it is not an `Error`, for a log or a wrapped error. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
