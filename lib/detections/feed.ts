import type { PrismaClient } from "@prisma/client";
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
  db: Pick<PrismaClient, "detection" | "agent">,
  tenantId: string,
  filter: FeedFilter,
  pageSize: number = FEED_PAGE_SIZE
): Promise<FeedPage> {
  const found = await db.detection.findMany({
    where: {
      tenantId,
      ...(filter.severity && { severity: filter.severity }),
      ...(filter.ungrouped && { caseId: null }),
    },
    // A cursor on the id, not a timestamp bound: detections of one moment are neither skipped nor repeated.
    ...(filter.after && { cursor: { id: filter.after }, skip: 1 }),
    orderBy: [{ timestamp: "desc" }, { id: "desc" }],
    take: pageSize + 1,
    select: { id: true, timestamp: true, technique: true, severity: true, agentId: true, caseId: true, meta: true },
  });
  const page = found.slice(0, pageSize);
  const agents = await db.agent.findMany({
    where: { tenantId, id: { in: Array.from(new Set(page.map((row) => row.agentId))) } },
    select: { id: true, hostname: true },
  });
  const hostname = new Map(agents.map((agent) => [agent.id, agent.hostname]));
  const rows = page.map(({ meta, ...row }) => ({ ...row, title: detectionTitle(meta), hostname: hostname.get(row.agentId) ?? null }));
  const last = page[page.length - 1];
  return { rows, older: found.length > pageSize && last ? { ...filter, after: last.id } : null };
}
