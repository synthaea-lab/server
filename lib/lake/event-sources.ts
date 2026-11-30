/**
 * The source text of each event of an ingest body, for the lake's `event` column (issue #77).
 *
 * The column is the event "byte for byte as received": `JSON.parse` then `JSON.stringify` rounds
 * every integer above 2^53, and `meta.timestamp_ns` (about 1.8e18) always is, so the lake keeps the
 * text the agent sent. This scans the body's text for the top-level `events` array and cuts out its
 * elements without parsing them.
 *
 * Pure: no I/O.
 */

const WHITESPACE = /\s/;

/**
 * The source text of each element of the body's top-level `events` array, in order, or null when the
 * body has none. The body must already be valid JSON (the route parsed it); like `JSON.parse`, the
 * last `events` key wins.
 */
export function eventSources(raw: string): string[] | null {
  return new EventsScanner(raw).scan();
}

/** +1 for an opening bracket, -1 for a closing one, 0 for anything else. */
function nesting(c: string): number {
  if (c === "{" || c === "[") return 1;
  if (c === "}" || c === "]") return -1;
  return 0;
}

/** The first character of an array element: anything but whitespace, a separator or a closing bracket. */
function startsElement(c: string): boolean {
  return !WHITESPACE.test(c) && c !== "," && c !== "}" && c !== "]";
}

/** One pass over a JSON text; `at` is the next character to read. */
class EventsScanner {
  private at = 0;

  constructor(private readonly raw: string) {}

  scan(): string[] | null {
    let found: string[] | null = null;
    let depth = 0;
    while (this.at < this.raw.length) {
      if (this.raw[this.at] === '"') {
        found = this.readString(depth === 1) ?? found;
      } else {
        depth += nesting(this.raw[this.at]);
        this.at += 1;
      }
    }
    return found;
  }

  /**
   * Reads past the string at `at`. When it is a top-level `"events"` key whose value is an array,
   * reads past the array too and returns its elements; otherwise returns null and stops right after
   * the string.
   */
  private readString(topLevel: boolean): string[] | null {
    const start = this.at;
    this.skipString();
    if (!topLevel || this.raw.slice(start, this.at) !== '"events"') return null;
    const afterKey = this.at;
    const elements = this.readEventsValue();
    if (elements === null) this.at = afterKey;
    return elements;
  }

  /** After an `"events"` string: the elements of the array it is the key of, or null when it is not such a key. */
  private readEventsValue(): string[] | null {
    this.skipWhitespace();
    if (this.raw[this.at] !== ":") return null;
    this.at += 1;
    this.skipWhitespace();
    if (this.raw[this.at] !== "[") return null;
    const elements = this.readArrayElements();
    this.at += 1; // the closing bracket of the events array
    return elements;
  }

  /** From the opening bracket at `at` to its closing bracket: the text of each element, trailing whitespace cut. */
  private readArrayElements(): string[] {
    const elements: string[] = [];
    let elementStart = -1;
    let depth = 0;
    this.at += 1;
    while (this.at < this.raw.length) {
      const c = this.raw[this.at];
      if (depth === 0) {
        if (nesting(c) < 0) break;
        if (elementStart < 0 && startsElement(c)) elementStart = this.at;
        else if (c === "," && elementStart >= 0) {
          elements.push(this.textFrom(elementStart));
          elementStart = -1;
        }
      }
      if (c === '"') {
        this.skipString();
      } else {
        depth += nesting(c);
        this.at += 1;
      }
    }
    if (elementStart >= 0) elements.push(this.textFrom(elementStart));
    return elements;
  }

  private textFrom(start: number): string {
    return this.raw.slice(start, this.at).trimEnd();
  }

  /** From the opening quote at `at` to just past the closing one, escapes included. */
  private skipString(): void {
    this.at += 1;
    while (this.at < this.raw.length && this.raw[this.at] !== '"') this.at += this.raw[this.at] === "\\" ? 2 : 1;
    this.at += 1;
  }

  private skipWhitespace(): void {
    while (this.at < this.raw.length && WHITESPACE.test(this.raw[this.at])) this.at += 1;
  }
}
