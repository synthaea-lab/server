import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * The value a conflicting insert proposed for `column`: PostgreSQL's `excluded.<column>`, which
 * the query builder has no call for. For the `set` of an `onConflictDoUpdate` that folds the new
 * row into the stored one (a sum, the latest of two times).
 */
export function excluded(column: AnyColumn): SQL {
  return sql`excluded.${sql.identifier(column.name)}`;
}
