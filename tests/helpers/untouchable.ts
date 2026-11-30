/**
 * A database client stand-in for a test that must not reach the database: reading any property
 * records it in `touched` and throws, so a route that touched the client answers from its own
 * `catch` (a 500) and the test sees what it reached for.
 */
export function untouchableClient(touched: string[]): object {
  return new Proxy(
    {},
    {
      get(_target, property) {
        touched.push(String(property));
        throw new Error(`database touched: ${String(property)}`);
      },
    }
  );
}
