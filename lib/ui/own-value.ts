/**
 * A table's value for a key that came from stored or remote data (a severity, a status, an
 * entity kind), or undefined. Only the table's own keys count: on a plain object, `constructor`
 * or `__proto__` would otherwise find an `Object.prototype` member and hand a function to a
 * badge. Pure, and safe in a client bundle.
 */
export function ownValue<V>(table: Readonly<Record<string, V>>, key: string): V | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
