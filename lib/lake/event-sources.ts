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
 * body has none. The body must already be valid JSON (the route parsed it). It reads keys as
 * `JSON.parse` does, so the two always agree on which array is the events: a key is compared once
 * its escapes are decoded (`"\u0065vents"` is `events`), and the last `events` key wins, even when
 * its value is not an array. A hostile agent once could have the lake archive one list while
 * detection ran on another, with a second, escaped `events` key.
 */
export function eventSources(raw: string): string[] | null {
  return new EventsScanner(raw).scan();
}

/** Whether a string token, quotes included, is the key `events` once its escapes are decoded. */
function isEventsKey(token: string): boolean {
  if (token === '"events"') return true;
  if (!token.includes("\\")) return false;
  try {
    return JSON.parse(token) === "events";
  } catch {
    return false;
  }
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
        const key = this.readString(depth === 1);
        if (key.isEvents) found = key.elements;
      } else {
        depth += nesting(this.raw[this.at]);
        this.at += 1;
      }
    }
    return found;
  }

  /**
   * Reads past the string at `at`. When it is a top-level `events` key, says so, and when its value
   * is an array reads past the array too and returns its elements (null for any other value, which
   * stops right after the key).
   */
  private readString(topLevel: boolean): { isEvents: false } | { isEvents: true; elements: string[] | null } {
    const start = this.at;
    this.skipString();
    if (!topLevel || !isEventsKey(this.raw.slice(start, this.at))) return { isEvents: false };
    const afterKey = this.at;
    // A key is followed by `:`; the same text as a value (`"kind":"events"`) is not one.
    this.skipWhitespace();
    if (this.raw[this.at] !== ":") {
      this.at = afterKey;
      return { isEvents: false };
    }
    this.at += 1;
    const elements = this.readEventsArray();
    if (elements === null) this.at = afterKey;
    return { isEvents: true, elements };
  }

  /** After an `events` key's colon: the elements of its value when it is an array, else null. */
  private readEventsArray(): string[] | null {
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
