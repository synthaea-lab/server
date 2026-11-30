import { and, desc, eq } from "drizzle-orm";
import type { NarrativeCitation } from "@/lib/cases/narrative";
import { citationsOf } from "@/lib/cases/narrative";
import type { Executor } from "@/lib/db";
import { caseNarratives, cases } from "@/lib/db/schema";
import {
  getPrevalenceBatch,
  lookedUpKeys,
  observationsOfDetections,
  prevalenceKey,
  triageLines,
} from "@/lib/prevalence/prevalence";

/**
 * Reading one case for the console page and `GET /api/cases/[id]`: the case, its detections
 * (newest first), its latest narrative and the fleet triage lines of each detection. Scoped to
 * the tenant, so another tenant's case is "not found". Server only.
 */

type CaseNarrative = typeof caseNarratives.$inferSelect;

type CaseWithDetections = NonNullable<Awaited<ReturnType<typeof findCase>>>;

export type CaseDetailDetection = CaseWithDetections["detections"][number];

/**
 * The latest narrative, with `stale` derived (not stored): true when a detection was attached to
 * the case after the narrative was generated.
 */
export type CaseDetailNarrative = Omit<CaseNarrative, "citations"> & {
  citations: NarrativeCitation[];
  stale: boolean;
};

export type CaseDetail = {
  case: Omit<CaseWithDetections, "detections">;
  detections: CaseDetailDetection[];
  narrative: CaseDetailNarrative | null;
  /** Per detection id: "seen on N hosts, first <date>" for what its event touched (issue #76). */
  prevalence: Record<string, ReturnType<typeof triageLines>>;
};

function findCase(db: Executor, tenantId: string, caseId: string) {
  return db.query.cases.findFirst({
    where: and(eq(cases.id, caseId), eq(cases.tenantId, tenantId)),
    with: { detections: { orderBy: (detections) => [desc(detections.timestamp)] } },
  });
}

function findLatestNarrative(db: Executor, caseId: string) {
  return db.query.caseNarratives.findFirst({
    where: eq(caseNarratives.caseId, caseId),
    orderBy: desc(caseNarratives.generatedAt),
  });
}

/** The case `caseId` of `tenantId`, or null when the tenant has no such case. */
export async function loadCaseDetail(
  db: Executor,
  tenantId: string,
  caseId: string
): Promise<CaseDetail | null> {
  const found = await findCase(db, tenantId, caseId);
  if (!found) return null;
  const { detections, ...caseFields } = found;

  const latest = await findLatestNarrative(db, found.id);
  const narrative = latest
    ? {
        ...latest,
        citations: citationsOf(latest.citations),
        stale: detections.some((d) => d.updatedAt > latest.generatedAt),
      }
    : null;

  return { case: caseFields, detections, narrative, prevalence: await prevalenceOf(db, tenantId, detections) };
}

/** One grouped prevalence lookup for the whole case, not one per detection. */
async function prevalenceOf(db: Executor, tenantId: string, detections: CaseDetailDetection[]): Promise<CaseDetail["prevalence"]> {
  const observations = observationsOfDetections(detections);
  const found = await getPrevalenceBatch(db, tenantId, observations);
  const lookedUp = new Set(lookedUpKeys(observations).map((o) => prevalenceKey(o.kind, o.key)));
  return Object.fromEntries(
    detections.map((d) => [d.id, triageLines(observationsOfDetections([d]), found, lookedUp)])
  );
}
