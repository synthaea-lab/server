import { and, countDistinct, eq, inArray } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { prevalenceSightings } from "@/lib/db/schema";
import type { FleetPrevalence } from "@/lib/cases/fleet-case";
import { countReportingHosts } from "@/lib/prevalence/prevalence";

/**
 * What the fleet-case join needs to know about the file hashes it may join on (#62): how many hosts
 * of the tenant have reported anything, and for each candidate hash how many of them have run it.
 * Both come from the prevalence sightings (`prevalence_sightings`, one row per `(kind, key, agent)`),
 * scoped to the tenant: another tenant's hosts are never counted. A hash with no sighting is absent
 * from the map, which the join reads as "not common".
 */
export async function loadFleetPrevalence(db: Executor, tenantId: string, hashes: string[]): Promise<FleetPrevalence> {
  const reportingHosts = await countReportingHosts(db, tenantId);
  const hostsWithHash = hashes.length > 0 ? await countHostsWithHashes(db, tenantId, hashes) : new Map<string, number>();
  return { reportingHosts, hostsWithHash };
}

/** Per candidate hash, how many of the tenant's hosts have run it. */
async function countHostsWithHashes(db: Executor, tenantId: string, hashes: string[]): Promise<Map<string, number>> {
  const rows = await db
    .select({ key: prevalenceSightings.key, hosts: countDistinct(prevalenceSightings.agentId) })
    .from(prevalenceSightings)
    .where(and(eq(prevalenceSightings.tenantId, tenantId), eq(prevalenceSightings.kind, "sha256"), inArray(prevalenceSightings.key, hashes)))
    .groupBy(prevalenceSightings.key);
  return new Map(rows.map((row) => [row.key, row.hosts]));
}
