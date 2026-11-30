import { and, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { agents, detections } from "@/lib/db/schema";
import { detectionTitle } from "@/lib/detections/view";
import { SEVERITY_ORDER } from "@/lib/ui/tone";

/**
 * The detection feed: every detection of the tenant, newest first, a page at a time. The filter
 * comes from the page's query string and is read here, so a filtered feed is a link. Server only
 * for `loadDetectionFeed`; `feedFilter` and `feedHref` are pure.
 */

export const FEED_PAGE_SIZE = 100;

export type Severity = (typeof SEVERITY_ORDER)[number];

export type FeedFilter = {
  severity: Severity | null;
  /** Only the detections no case holds yet: the evidence the grouping has not reached. */
  ungrouped: boolean;
  /** The page starts after this detection, in the feed's order; null is the newest page. */
  after: string | null;
};

type Param = string | string[] | undefined;

function single(param: Param): string | undefined {
  return typeof param === "string" ? param : undefined;
}

/** The filter a query string names; anything it does not understand is left out, never an error. */
export function feedFilter(params: { severity?: Param; ungrouped?: Param; after?: Param }): FeedFilter {
  const severity = single(params.severity);
  return {
    severity: (SEVERITY_ORDER as readonly string[]).includes(severity ?? "") ? (severity as Severity) : null,
    ungrouped: single(params.ungrouped) === "1",
    after: single(params.after) || null,
  };
}

/** The feed's address for a filter; the unfiltered newest page is the bare page. */
export function feedHref(filter: FeedFilter): string {
  const query = new URLSearchParams();
  if (filter.severity) query.set("severity", filter.severity);
  if (filter.ungrouped) query.set("ungrouped", "1");
  if (filter.after) query.set("after", filter.after);
  const text = query.toString();
  return text ? `/console/detections?${text}` : "/console/detections";
}

export type FeedRow = {
  id: string;
  timestamp: Date;
  technique: string;
  severity: string;
  title: string | null;
  agentId: string;
  hostname: string | null;
  caseId: string | null;
};

export type FeedPage = { rows: FeedRow[]; older: FeedFilter | null };

export async function loadDetectionFeed(
  db: Executor,
  tenantId: string,
  filter: FeedFilter,
  pageSize: number = FEED_PAGE_SIZE
): Promise<FeedPage> {
  const found = await loadFeedRows(db, tenantId, filter, pageSize + 1);
  const page = found.slice(0, pageSize);
  const hostname = await hostnamesOf(db, tenantId, page);
  const rows = page.map(({ meta, ...row }) => ({ ...row, title: detectionTitle(meta), hostname: hostname.get(row.agentId) ?? null }));
  const last = page[page.length - 1];
  return { rows, older: found.length > pageSize && last ? { ...filter, after: last.id } : null };
}

/** The filter's detections, newest first, at most `limit`; from the page start when there is one. */
async function loadFeedRows(db: Executor, tenantId: string, filter: FeedFilter, limit: number) {
  const start = filter.after === null ? null : await pageStart(db, filter.after);
  // A page start no detection has any more is an empty page, as a cursor that is not found.
  if (start === undefined) return [];
  return db
    .select({
      id: detections.id,
      timestamp: detections.timestamp,
      technique: detections.technique,
      severity: detections.severity,
      agentId: detections.agentId,
      caseId: detections.caseId,
      meta: detections.meta,
    })
    .from(detections)
    .where(
      and(
        eq(detections.tenantId, tenantId),
        filter.severity ? eq(detections.severity, filter.severity) : undefined,
        filter.ungrouped ? isNull(detections.caseId) : undefined,
        start ? afterInFeedOrder(start) : undefined
      )
    )
    .orderBy(desc(detections.timestamp), desc(detections.id))
    .limit(limit);
}

type FeedPosition = { id: string; timestamp: Date };

/** Where the page starts in the feed's order: the detection `after` names, or undefined when there is none. */
async function pageStart(db: Executor, after: string): Promise<FeedPosition | undefined> {
  const [start] = await db.select({ id: detections.id, timestamp: detections.timestamp }).from(detections).where(eq(detections.id, after));
  return start;
}

/**
 * The detections strictly after `start` in the feed's order (newest first, then by id): a cursor
 * on the id, not a timestamp bound, so detections of one moment are neither skipped nor repeated.
 * Strictly after, not "from it, then skip one": the start (the previous page's last row) may no
 * longer match the filter (grouped since, on the ungrouped view), and skipping it then dropped a
 * real detection from the page.
 */
function afterInFeedOrder(start: FeedPosition) {
  return or(lt(detections.timestamp, start.timestamp), and(eq(detections.timestamp, start.timestamp), lt(detections.id, start.id)));
}

/** The hostname of each host the detections were seen on. */
async function hostnamesOf(db: Executor, tenantId: string, seen: { agentId: string }[]): Promise<Map<string, string | null>> {
  const named = await db
    .select({ id: agents.id, hostname: agents.hostname })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), inArray(agents.id, Array.from(new Set(seen.map((row) => row.agentId))))));
  return new Map(named.map((agent) => [agent.id, agent.hostname]));
}
