import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/lib/db";
import { binaryReleases, contentReleases } from "@/lib/db/schema";
import { ReleaseStatusSchema, RingSchema, type ReleaseStatus } from "@/lib/domain";

export type { ReleaseStatus } from "@/lib/domain";

/**
 * The release rows of a ring, binary (`binary_releases`) or content (`content_releases`). The two
 * tables have the same columns, so every lookup takes the table and serves both.
 */
export type ReleaseTable = typeof contentReleases | typeof binaryReleases;

/** A row of either release table. */
export type Release = typeof contentReleases.$inferSelect;

/** Which releases of a tenant's ring a lookup reads. */
export type ReleaseSelection = {
  tenantId: string;
  ring: string;
  /** Only releases in one of these statuses; any status when absent. */
  statuses?: readonly ReleaseStatus[];
  /** Only this release number. */
  releaseVersion?: number;
  /** Only releases numbered below this one. */
  below?: number;
};

function selected(table: ReleaseTable, selection: ReleaseSelection) {
  const { tenantId, ring, statuses, releaseVersion, below } = selection;
  return and(
    eq(table.tenantId, tenantId),
    eq(table.ring, ring),
    statuses === undefined ? undefined : inArray(table.status, [...statuses]),
    releaseVersion === undefined ? undefined : eq(table.releaseVersion, releaseVersion),
    below === undefined ? undefined : lt(table.releaseVersion, below)
  );
}

/** The selected release with the highest number; none when the selection is empty. */
export async function newestRelease(db: Executor, table: ReleaseTable, selection: ReleaseSelection): Promise<Release | undefined> {
  const [release] = await db
    .select()
    .from(table)
    .where(selected(table, selection))
    .orderBy(desc(table.releaseVersion))
    .limit(1);
  return release;
}

/** The `ring` and `status` query parameters a release list route accepts; both optional. */
export const ReleaseListQuerySchema = z.object({
  ring: RingSchema.optional(),
  status: ReleaseStatusSchema.optional(),
});

export type ReleaseListing = z.infer<typeof ReleaseListQuerySchema> & { limit: number };

/** A tenant's releases, by ring and newest first within a ring, optionally of one ring or status. */
export function listReleases(db: Executor, table: ReleaseTable, tenantId: string, listing: ReleaseListing): Promise<Release[]> {
  return db
    .select()
    .from(table)
    .where(
      and(
        eq(table.tenantId, tenantId),
        listing.ring ? eq(table.ring, listing.ring) : undefined,
        listing.status ? eq(table.status, listing.status) : undefined
      )
    )
    .orderBy(asc(table.ring), desc(table.releaseVersion))
    .limit(listing.limit);
}

export type NewRelease = Pick<Release, "tenantId" | "ring" | "releaseVersion" | "manifestUrl" | "manifestSha256" | "status" | "releasedAt">;

/** Writes a new release row; a number the ring already has fails with a unique violation. */
export async function insertRelease(tx: Tx, table: ReleaseTable, release: NewRelease): Promise<Release> {
  const [created] = await tx.insert(table).values(release).returning();
  return created;
}

/** Sets a release's status and returns the changed row. Called on a row read in the same transaction. */
export async function setReleaseStatus(tx: Tx, table: ReleaseTable, releaseId: string, status: ReleaseStatus): Promise<Release> {
  const [changed] = await tx.update(table).set({ status }).where(eq(table.id, releaseId)).returning();
  if (!changed) throw new Error(`release ${releaseId} was deleted while its status was being changed`);
  return changed;
}

/**
 * Halts a content release only if it is still active; false, changing nothing, when it is not
 * (halted or rolled back since it was read).
 */
export async function haltIfStillActive(tx: Tx, releaseId: string): Promise<boolean> {
  const halted = await tx
    .update(contentReleases)
    .set({ status: "halted" })
    .where(and(eq(contentReleases.id, releaseId), eq(contentReleases.status, "active")))
    .returning({ id: contentReleases.id });
  return halted.length > 0;
}

/** Every content release of every tenant and ring, with where its manifest is. */
export function listContentReleaseManifests(db: Executor): Promise<Array<{ id: string; manifestUrl: string }>> {
  return db.select({ id: contentReleases.id, manifestUrl: contentReleases.manifestUrl }).from(contentReleases);
}
