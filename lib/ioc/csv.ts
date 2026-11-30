/**
 * CSV source for the IOC feed builder (issue #60).
 *
 * Reads a threat-intelligence feed published as CSV (RFC 4180: quoted fields, `""` for a quote,
 * CRLF or LF, a newline inside quotes) and hands its indicators to {@link buildFeedFromLines}, so a
 * CSV feed goes through the same normalisation, device rules and public-suffix gate as a plain
 * `kind:value` one and yields the same bytes for the same indicators.
 *
 * The caller names the column that holds the indicator and, optionally, the one that holds its
 * kind. Without a kind column every row is `defaultKind`. A row's problem (a short row, an unknown
 * kind, a bad value) is counted and listed with the line the record starts on, never fatal: one
 * bad row does not discard a feed. A wrong column name is a configuration error and throws.
 *
 * Pure: no I/O, no clock.
 */

import {
  assertFeedSource,
  buildFeedFromLines,
  refusedLine,
  type FeedInput,
  type FeedResult,
  type IocKind,
  type SourceLine,
} from "@/lib/ioc/feed";

/**
 * Spellings of a kind that feeds use, mapped to the engine's three. Anything else is refused.
 * A `Map`, not an object literal: a cell reading `constructor` must not find Object.prototype's.
 */
const KIND_ALIASES = new Map<string, IocKind>([
  ["sha256", "sha256"],
  ["sha-256", "sha256"],
  ["ip", "ip"],
  ["ipv4", "ip"],
  ["ipv6", "ip"],
  ["ip-src", "ip"],
  ["ip-dst", "ip"],
  ["ip_src", "ip"],
  ["ip_dst", "ip"],
  ["domain", "domain"],
  ["fqdn", "domain"],
  ["hostname", "domain"],
]);

export interface CsvFeedInput extends Omit<FeedInput, "text"> {
  csv: string;
  /** The indicator column: a header name (case-insensitive) or, without a header, a 0-based index. */
  valueColumn: string | number;
  /** The kind column, same addressing. Absent: every row is `defaultKind`. */
  typeColumn?: string | number;
  /** Whether the first record is a header row naming the columns. Default true. */
  hasHeader?: boolean;
}

/** A CSV record and the 1-based line it starts on. A record can span lines when a quoted field does. */
interface CsvRecord {
  line: number;
  fields: string[];
}

/** What {@link parseCsv} could not read: the record it stopped in. */
interface CsvFault {
  line: number;
  text: string;
}

/**
 * RFC 4180 records of `text`. A line starting with `#` (outside a quoted field) is a comment, as in
 * the plain feed format, and a blank line is skipped. A UTF-8 byte-order mark is dropped. An
 * unterminated quote swallows the rest of the text, so it is reported as a fault and parsing stops
 * there: what came before is kept.
 */
export function parseCsv(text: string): { records: CsvRecord[]; fault?: CsvFault } {
  return new CsvReader(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).read();
}

/** One pass over a CSV text, a character at a time; `at` is the next character to read. */
class CsvReader {
  private readonly records: CsvRecord[] = [];
  private fields: string[] = [];
  private field = "";
  private inQuotes = false;
  /** The current field started with a quote, so a later quote in it is a literal. */
  private quoted = false;
  private line = 1;
  private recordLine = 1;
  private atRecordStart = true;
  private at = 0;

  constructor(private readonly src: string) {}

  read(): { records: CsvRecord[]; fault?: CsvFault } {
    while (this.at < this.src.length) this.step();
    if (this.inQuotes) return { records: this.records, fault: { line: this.recordLine, text: this.field } };
    if (!this.atRecordStart) this.endRecord();
    return { records: this.records };
  }

  private step(): void {
    if (this.inQuotes) this.readQuotedChar();
    else if (this.atRecordStart && this.src[this.at] === "#") this.skipCommentLine();
    else this.readUnquotedChar();
  }

  private readQuotedChar(): void {
    const c = this.src[this.at];
    if (c === '"' && this.src[this.at + 1] === '"') {
      this.field += '"';
      this.at += 2;
      return;
    }
    if (c === '"') {
      this.inQuotes = false;
    } else {
      if (c === "\n") this.line++;
      this.field += c;
    }
    this.at++;
  }

  /** A comment runs to the end of its line. */
  private skipCommentLine(): void {
    const newline = this.src.indexOf("\n", this.at);
    this.at = newline === -1 ? this.src.length : newline + 1;
    this.line++;
  }

  private readUnquotedChar(): void {
    const c = this.src[this.at];
    if (this.atRecordStart) {
      this.recordLine = this.line;
      this.atRecordStart = false;
    }
    if (c === '"' && this.field === "" && !this.quoted) {
      this.inQuotes = true;
      this.quoted = true;
    } else if (c === ",") {
      this.endField();
    } else if (c === "\n") {
      this.endRecord();
      this.line++;
    } else if (!(c === "\r" && this.src[this.at + 1] === "\n")) {
      // The CR of a CRLF is dropped: its LF ends the record on the next character.
      this.field += c;
    }
    this.at++;
  }

  private endField(): void {
    this.fields.push(this.field);
    this.field = "";
    this.quoted = false;
  }

  /** Ends the record; a blank line (one empty field) is not a record. */
  private endRecord(): void {
    this.endField();
    if (!(this.fields.length === 1 && this.fields[0] === "")) this.records.push({ line: this.recordLine, fields: this.fields });
    this.fields = [];
    this.atRecordStart = true;
  }
}

function resolveColumn(header: string[] | undefined, column: string | number, label: string): number {
  if (typeof column === "number") {
    if (!Number.isInteger(column) || column < 0) throw new RangeError(`${label} must be a non-negative integer`);
    return column;
  }
  if (header === undefined) throw new RangeError(`${label} is a name but the CSV has no header row`);
  const wanted = column.trim().toLowerCase();
  const found = header.findIndex((h) => h.trim().toLowerCase() === wanted);
  if (found === -1) throw new RangeError(`${label} ${JSON.stringify(column)} is not in the header`);
  return found;
}

/** Where a row's value and kind are, and how many fields a row has when a header says so. */
interface CsvColumns {
  valueAt: number;
  typeAt?: number;
  width?: number;
}

/**
 * The header row (when the input says there is one) and the data rows after it.
 *
 * @throws RangeError when a header is expected and there is no record at all.
 */
function splitHeader(records: CsvRecord[], hasHeader: boolean): { header?: string[]; rows: CsvRecord[] } {
  if (!hasHeader) return { rows: records };
  if (records.length === 0) throw new RangeError("the CSV has no header row");
  return { header: records[0].fields, rows: records.slice(1) };
}

/** @throws RangeError for a column that cannot be found (the value column is resolved first). */
function resolveColumns(header: string[] | undefined, input: CsvFeedInput): CsvColumns {
  const valueAt = resolveColumn(header, input.valueColumn, "valueColumn");
  const typeAt = input.typeColumn === undefined ? undefined : resolveColumn(header, input.typeColumn, "typeColumn");
  return { valueAt, typeAt, width: header?.length };
}

/** One data row as a source line: `kind:value`, or why it was refused. */
function rowLine({ line, fields }: CsvRecord, columns: CsvColumns, defaultKind: IocKind | undefined): SourceLine {
  const value = fields[columns.valueAt];
  if ((columns.width !== undefined && fields.length !== columns.width) || value === undefined) {
    return refusedLine(line, "bad_csv", `${fields.length} fields`);
  }
  if (columns.typeAt === undefined) {
    return defaultKind === undefined ? refusedLine(line, "unknown_kind", value) : { line, text: `${defaultKind}:${value.trim()}` };
  }
  const rawKind = fields[columns.typeAt] ?? "";
  const kind = KIND_ALIASES.get(rawKind.trim().toLowerCase());
  return kind === undefined ? refusedLine(line, "unknown_kind", rawKind) : { line, text: `${kind}:${value.trim()}` };
}

/**
 * Builds one feed file from a CSV source.
 *
 * @throws RangeError for an invalid feed name, a source over `MAX_FEED_TEXT_BYTES`, or a
 *   column that cannot be found.
 */
export function buildFeedFromCsv(input: CsvFeedInput): FeedResult {
  assertFeedSource(input.feed, input.csv);
  const { records, fault } = parseCsv(input.csv);
  const { header, rows } = splitHeader(records, input.hasHeader ?? true);
  const columns = resolveColumns(header, input);
  const lines = rows.map((row) => rowLine(row, columns, input.defaultKind));
  // An unterminated quote is one more rejection, at the line its record began on.
  if (fault !== undefined) lines.push(refusedLine(fault.line, "bad_csv", fault.text));
  return buildFeedFromLines({ ...input, defaultKind: undefined }, lines);
}
