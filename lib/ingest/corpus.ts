import { and, asc, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import fs from "fs/promises";
import path from "path";
import { recordAudit } from "@/lib/audit";
import type { Db, Executor, Tx } from "@/lib/db";
import { isForeignKeyViolation } from "@/lib/db/errors";
import { corpusSamples, corpusVersions } from "@/lib/db/schema";
import { corpusExportDir } from "@/lib/content/storage-paths";
import { exportCorpus } from "@/lib/ingest/corpus-export";

/** Lifecycle of a corpus version: `collecting` to `finalizing` to `finalized` (`archived` is set elsewhere). */
export const CORPUS_VERSION_STATUSES = ["collecting", "finalizing", "finalized", "archived"] as const;
export type CorpusVersionStatus = (typeof CORPUS_VERSION_STATUSES)[number];

/**
 * A `finalizing` claim older than this is taken to belong to a process that died (restart,
 * SIGTERM, OOM while loading the samples), and the next finalize takes it over. Far above the
 * time an export takes, so a live finalize is not taken over in practice; if it ever is, the
 * old one notices (`FinalizeClaimLostError`) and writes nothing more.
 */
export const FINALIZE_STALE_AFTER_MS = 30 * 60 * 1000;

/** One normalized telemetry sample an agent submits for the T3 corpus. */
export interface CorpusSampleInput {
  timestamp: string;
  eventType: string;
  event: Record<string, unknown>;
}

export type SubmitSamplesResult =
  | { outcome: "accepted"; totalSamples: number }
  | { outcome: "notCollecting"; status: string }
  | { outcome: "versionGone" };

/** Thrown inside the transaction so it rolls back the samples already inserted. */
class VersionNotCollectingError extends Error {}

/**
 * Adds a batch of samples to a tenant's corpus version, creating the version on its first
 * submit. Everything runs in one transaction, which closes three races the handler had
 * (SV-019):
 *
 * - the version is created with `INSERT ... ON CONFLICT DO NOTHING`: concurrent first submits of
 *   a version all end on the same row instead of the losers failing on the unique key;
 * - the samples are inserted first, and the version row is locked last, by the guarded
 *   `UPDATE ... WHERE status = 'collecting'` that bumps `sampleCount`. The lock lasts only
 *   until commit, not across the whole insert, so submits do not queue on the row while a
 *   batch of up to 1000 rows is written. A finalize that claims the row first makes the
 *   `UPDATE` match nothing: the transaction rolls back and nothing is left in the version;
 * - the samples and the `sampleCount` increment commit together.
 *
 * `totalSamples` is the stored count after this batch.
 */
export async function submitSamples(
  db: Db,
  agent: { id: string; tenantId: string },
  submission: { corpusVersion: number; samples: CorpusSampleInput[] }
): Promise<SubmitSamplesResult> {
  try {
    return await db.transaction((tx) => addSamples(tx, agent, submission));
  } catch (error) {
    if (error instanceof VersionNotCollectingError) return refusedSubmission(db, agent.tenantId, submission.corpusVersion);
    // The version (or its tenant) was deleted between the check and the insert.
    if (isForeignKeyViolation(error)) return { outcome: "versionGone" };
    throw error;
  }
}

/** The body of `submitSamples`' transaction. Throws `VersionNotCollectingError` to roll it back. */
async function addSamples(
  tx: Tx,
  agent: { id: string; tenantId: string },
  { corpusVersion, samples }: { corpusVersion: number; samples: CorpusSampleInput[] }
): Promise<SubmitSamplesResult> {
  await tx
    .insert(corpusVersions)
    .values({
      tenantId: agent.tenantId,
      version: corpusVersion,
      sampleCount: 0,
      status: "collecting" satisfies CorpusVersionStatus,
      collectionStart: new Date(),
    })
    .onConflictDoNothing();

  const version = await findVersion(tx, agent.tenantId, corpusVersion);
  if (!version) return { outcome: "versionGone" };
  if (version.status !== "collecting") return { outcome: "notCollecting", status: version.status };

  await tx.insert(corpusSamples).values(
    samples.map((sample) => ({
      tenantId: agent.tenantId,
      corpusVersionId: version.id,
      agentId: agent.id,
      timestamp: new Date(sample.timestamp),
      eventType: sample.eventType,
      event: sample.event,
    }))
  );
  const [counted] = await tx
    .update(corpusVersions)
    .set({ sampleCount: sql<number>`${corpusVersions.sampleCount} + ${samples.length}` })
    .where(and(eq(corpusVersions.id, version.id), eq(corpusVersions.status, "collecting" satisfies CorpusVersionStatus)))
    .returning({ sampleCount: corpusVersions.sampleCount });
  // Returning here would commit the samples: throw to roll them back.
  if (!counted) throw new VersionNotCollectingError();
  return { outcome: "accepted", totalSamples: counted.sampleCount };
}

/** Why a submit that found its version claimed mid-transaction was refused. */
async function refusedSubmission(db: Executor, tenantId: string, versionNumber: number): Promise<SubmitSamplesResult> {
  const current = await findVersion(db, tenantId, versionNumber);
  return current ? { outcome: "notCollecting", status: current.status } : { outcome: "versionGone" };
}

/** A tenant's version by its number. */
async function findVersion(db: Executor, tenantId: string, versionNumber: number): Promise<{ id: string; status: string } | undefined> {
  const [version] = await db
    .select({ id: corpusVersions.id, status: corpusVersions.status })
    .from(corpusVersions)
    .where(and(eq(corpusVersions.tenantId, tenantId), eq(corpusVersions.version, versionNumber)));
  return version;
}

export type ClaimForFinalizeResult =
  | { outcome: "claimed"; versionId: string; claimedAt: Date }
  | { outcome: "notFound" }
  | { outcome: "notCollecting"; status: string };

/** Thrown when this finalize no longer owns the claim (another finalize took it over). */
class FinalizeClaimLostError extends Error {}

/**
 * Claims a tenant's version for finalize: `collecting` to `finalizing`, stamping
 * `finalizingSince`. The guarded update takes the row lock, so it waits for a submit that is
 * committing, and every later submit sees `finalizing` and is refused. A `finalizing` claim
 * older than `FINALIZE_STALE_AFTER_MS` is taken over, which is the way out of a process that
 * died mid-export.
 */
export async function claimForFinalize(
  db: Executor,
  tenantId: string,
  versionNumber: number,
  now: Date = new Date()
): Promise<ClaimForFinalizeResult> {
  const version = await findVersion(db, tenantId, versionNumber);
  if (!version) return { outcome: "notFound" };

  const claimed = await db
    .update(corpusVersions)
    .set({ status: "finalizing", finalizingSince: now })
    .where(and(eq(corpusVersions.id, version.id), isClaimable(new Date(now.getTime() - FINALIZE_STALE_AFTER_MS))));
  if (claimed.rowCount === 1) return { outcome: "claimed", versionId: version.id, claimedAt: now };

  const [current] = await db.select({ status: corpusVersions.status }).from(corpusVersions).where(eq(corpusVersions.id, version.id));
  return current ? { outcome: "notCollecting", status: current.status } : { outcome: "notFound" };
}

/** A version a finalize may claim: still collecting, or claimed by a finalize taken to be dead. */
function isClaimable(staleBefore: Date): SQL | undefined {
  const finalizing = eq(corpusVersions.status, "finalizing" satisfies CorpusVersionStatus);
  return or(
    eq(corpusVersions.status, "collecting" satisfies CorpusVersionStatus),
    and(finalizing, lt(corpusVersions.finalizingSince, staleBefore)),
    // No stamp: claimed before the column existed, so no live finalize can own it.
    and(finalizing, isNull(corpusVersions.finalizingSince))
  );
}

/** The claim `claimedAt` on a version, still held: `finalizing` with this claim's own stamp. */
function isHeldClaim(versionId: string, claimedAt: Date): SQL | undefined {
  return and(
    eq(corpusVersions.id, versionId),
    eq(corpusVersions.status, "finalizing" satisfies CorpusVersionStatus),
    eq(corpusVersions.finalizingSince, claimedAt)
  );
}

/**
 * Puts a version whose export failed back to `collecting`. Guarded on this claim's own
 * `finalizingSince`: it never reopens a finalized version, nor a claim another finalize took over.
 */
export async function reopenAfterFailedFinalize(db: Executor, versionId: string, claimedAt: Date): Promise<void> {
  await db
    .update(corpusVersions)
    .set({ status: "collecting", finalizingSince: null })
    .where(isHeldClaim(versionId, claimedAt));
}

export interface ExportedCorpusVersion {
  sampleCount: number;
  exportUrl: string;
  exportSha256: string;
}

export type FinalizeCorpusOutcome =
  | { outcome: "finalized"; exported: ExportedCorpusVersion }
  | { outcome: "notFound" }
  | { outcome: "notCollecting"; status: string }
  | { outcome: "claimLost" };

type FinalizeRequest = { tenantId: string; userId: string; versionNumber: number };
type HeldClaim = FinalizeRequest & { versionId: string; claimedAt: Date };

/**
 * Finalizes a tenant's corpus version: claims it, exports its samples to JSONL and marks it
 * `finalized` with its audit row. `claimLost` when another finalize took the claim over
 * mid-export. On any other failure the version is reopened, so submits and a retry work again,
 * and the error is rethrown.
 */
export async function finalizeCorpus(db: Db, request: FinalizeRequest): Promise<FinalizeCorpusOutcome> {
  // Claimed before the export (see `claimForFinalize`): the export then reads every sample that
  // `sampleCount` counts. A claim left by a process that died is taken over.
  const claim = await claimForFinalize(db, request.tenantId, request.versionNumber);
  if (claim.outcome !== "claimed") return claim;
  const held = { ...request, versionId: claim.versionId, claimedAt: claim.claimedAt };
  try {
    return { outcome: "finalized", exported: await exportCorpusVersion(db, held) };
  } catch (error) {
    if (error instanceof FinalizeClaimLostError) return { outcome: "claimLost" };
    await reopenAfterFailedFinalize(db, held.versionId, held.claimedAt);
    throw error;
  }
}

/**
 * Exports a claimed version to JSONL under `storage/corpus/<tenantId>`, then marks it
 * `finalized`. The caller holds the claim, so no sample is added meanwhile. Throws
 * `FinalizeClaimLostError` if the claim was taken over, before it writes the `finalized` state.
 */
async function exportCorpusVersion(db: Db, claim: HeldClaim): Promise<ExportedCorpusVersion> {
  const samples = await db
    .select({
      timestamp: corpusSamples.timestamp,
      eventType: corpusSamples.eventType,
      event: corpusSamples.event,
      agentId: corpusSamples.agentId,
    })
    .from(corpusSamples)
    .where(eq(corpusSamples.corpusVersionId, claim.versionId))
    .orderBy(asc(corpusSamples.timestamp));
  const exported = exportCorpus(samples);
  const exportUrl = await writeCorpusExport(claim.tenantId, claim.versionNumber, exported.bytes);
  return db.transaction((tx) => markFinalized(tx, claim, { exportUrl, exportSha256: exported.sha256 }));
}

/** Writes a version's export file and answers the URL it is served at. */
async function writeCorpusExport(tenantId: string, versionNumber: number, bytes: Buffer): Promise<string> {
  const exportDir = corpusExportDir(tenantId);
  await fs.mkdir(exportDir, { recursive: true });
  const exportFilename = `corpus-v${versionNumber}.jsonl`;
  await fs.writeFile(path.join(exportDir, exportFilename), bytes);
  return `/storage/corpus/${tenantId}/${exportFilename}`;
}

/**
 * Moves a version this finalize still holds to `finalized` and writes its audit row, in `tx`:
 * a finalize never lands without its audit row, and a failed audit leaves the claim for the
 * caller to reopen.
 */
async function markFinalized(
  tx: Tx,
  claim: HeldClaim,
  file: { exportUrl: string; exportSha256: string }
): Promise<ExportedCorpusVersion> {
  const [finalized] = await tx
    .update(corpusVersions)
    .set({ status: "finalized", collectionEnd: new Date(), ...file, finalizingSince: null })
    .where(isHeldClaim(claim.versionId, claim.claimedAt))
    .returning({ sampleCount: corpusVersions.sampleCount });
  if (!finalized) throw new FinalizeClaimLostError();

  const exported = { sampleCount: finalized.sampleCount, ...file };
  await recordAudit(tx, {
    tenantId: claim.tenantId,
    userId: claim.userId,
    action: "corpus.version.finalize",
    resource: `corpus_versions/${claim.versionId}`,
    details: { version: claim.versionNumber, ...exported },
  });
  return exported;
}

