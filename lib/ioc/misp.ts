/**
 * MISP source for the IOC feed builder (issue #60).
 *
 * Reads a MISP export (the JSON of `/events/restSearch` or of one event: `{"response": [{"Event":
 * ...}]}`, `{"Event": ...}` or a bare event) and hands the attributes the engine can match to
 * {@link buildFeedFromLines}, so a MISP feed goes through the same normalisation, device rules and
 * public-suffix gate as the other sources and yields the same bytes for the same indicators.
 *
 * Taken, from `Event.Attribute` and from the attributes of `Event.Object`:
 *
 *   sha256 -> sha256    ip-src, ip-dst -> ip    domain, hostname -> domain
 *
 * - `to_ids` must be true. MISP uses it to mark an attribute as a detection indicator; one without it
 *   is context (a victim's address, a sample's name) and publishing it as a detection would raise
 *   findings on it. Refused as `not_for_detection`.
 * - A `deleted` attribute is refused as `deleted`, and so is every attribute of a `deleted` object:
 *   MISP soft-deletes an object as a whole, without necessarily flagging its attributes one by one.
 * - Composite types (`ip-src|port`, `filename|sha256`, `domain|ip`), `md5`, `sha1`, `url`, `email-*`
 *   and everything else are `unknown_kind`: the engine does not match them, and a
 *   composite is never split, because half of `domain|ip` is not the indicator the feed claimed.
 * - MISP carries no expiry on an attribute (decay is a scoring model computed by MISP itself), so none
 *   is applied here. Filter on the MISP side (`publish_timestamp`, `last`, `decayingModel`).
 *
 * Rejections carry the attribute's 1-based position in the order read (event attributes of each
 * event, then its objects') in place of a line number. Attributes of other categories are not
 * skipped: every attribute that is read is counted.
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
import { isRecord, parseJsonSource } from "@/lib/ioc/json-source";

export interface MispFeedInput extends Omit<FeedInput, "text" | "defaultKind"> {
  /** The export's JSON text. */
  json: string;
}

/**
 * The MISP attribute types the engine matches, and the kind each is. A `Map`, not an object
 * literal: an attribute typed `constructor` must not find Object.prototype's.
 */
const KIND_OF = new Map<string, IocKind>([
  ["sha256", "sha256"],
  ["ip-src", "ip"],
  ["ip-dst", "ip"],
  ["domain", "domain"],
  ["hostname", "domain"],
]);

/** MISP serialises booleans as `true`/`false` or as `"1"`/`"0"`, depending on the endpoint. */
function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

/** The events an export holds, whatever envelope it came in. */
function eventsOf(parsed: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(parsed)) return parsed.flatMap((item) => eventsOf(item) ?? []);
  if (!isRecord(parsed)) return null;
  if (Array.isArray(parsed.response)) return parsed.response.flatMap((item) => eventsOf(item) ?? []);
  if (isRecord(parsed.Event)) return [parsed.Event];
  if (Array.isArray(parsed.Attribute) || Array.isArray(parsed.Object)) return [parsed];
  return null;
}

/** An attribute as read, and whether the object it sits in is deleted. */
interface ReadAttribute {
  attribute: unknown;
  inDeletedObject: boolean;
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Every attribute of the events in the order read: each event's own, then its objects'. */
function attributesInOrder(events: Record<string, unknown>[]): ReadAttribute[] {
  return events.flatMap((event) => [
    ...listOf(event.Attribute).map((attribute) => ({ attribute, inDeletedObject: false })),
    ...listOf(event.Object)
      .filter(isRecord)
      .flatMap((object) => {
        const inDeletedObject = truthy(object.deleted);
        return listOf(object.Attribute).map((attribute) => ({ attribute, inDeletedObject }));
      }),
  ]);
}

/** One attribute as a source line: `kind:value`, or why it was refused. */
function attributeLine(line: number, { attribute, inDeletedObject }: ReadAttribute): SourceLine {
  if (!isRecord(attribute) || typeof attribute.type !== "string" || typeof attribute.value !== "string") {
    return refusedLine(line, "bad_misp", "attribute without a type and a value");
  }
  const { type, value } = attribute;
  if (inDeletedObject || truthy(attribute.deleted)) return refusedLine(line, "deleted", value);
  const kind = KIND_OF.get(type);
  if (kind === undefined) return refusedLine(line, "unknown_kind", `${type}: ${value}`);
  if (!truthy(attribute.to_ids)) return refusedLine(line, "not_for_detection", value);
  return { line, text: `${kind}:${value.trim()}` };
}

/**
 * Builds one feed file from a MISP export.
 *
 * @throws RangeError for an invalid feed name, a source over `MAX_FEED_TEXT_BYTES`, or text
 *   that holds no MISP event (not JSON, or no `Event`/`response` envelope).
 */
export function buildFeedFromMisp(input: MispFeedInput): FeedResult {
  assertFeedSource(input.feed, input.json);
  const events = eventsOf(parseJsonSource(input.json));
  if (events === null || events.length === 0) {
    throw new RangeError("the source holds no MISP event (expected `response`, `Event` or an event with `Attribute`)");
  }
  const lines = attributesInOrder(events).map((read, index) => attributeLine(index + 1, read));
  return buildFeedFromLines({ ...input, defaultKind: undefined }, lines);
}
