/**
 * What the JSON sources of the IOC feed builder (STIX, MISP) share: reading the text, and telling
 * an object from the other JSON values before looking inside it.
 *
 * Pure: no I/O, no clock.
 */

/** A JSON object, as opposed to an array, a primitive or null. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The parsed JSON of a source.
 *
 * @throws RangeError when the text is not JSON: a source the caller got wrong, said plainly.
 */
export function parseJsonSource(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new RangeError("the source is not JSON");
  }
}
