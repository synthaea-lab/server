import { Prisma, type PrismaClient } from "@prisma/client";
import fs from "fs/promises";
import path from "path";
import { recordAudit } from "@/lib/audit";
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
  event: Prisma.InputJsonObject;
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
 * - `createMany(..., skipDuplicates)` is `INSERT ... ON CONFLICT DO NOTHING`: concurrent first
 *   submits of a version all end on the same row instead of the losers failing with P2002;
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
  db: PrismaClient,
  agent: { id: string; tenantId: string },
  submission: { corpusVersion: number; samples: CorpusSampleInput[] }
): Promise<SubmitSamplesResult> {
  const { corpusVersion, samples } = submission;
  const key = { tenantId_version: { tenantId: agent.tenantId, version: corpusVersion } };
  try {
    return await db.$transaction(async (tx) => {
      await tx.corpusVersion.createMany({
        data: [
          {
            tenantId: agent.tenantId,
            version: corpusVersion,
            sampleCount: 0,
            status: "collecting" satisfies CorpusVersionStatus,
            collectionStart: new Date(),
          },
        ],
        skipDuplicates: true,
      });

      const version = await tx.corpusVersion.findUnique({
        where: key,
        select: { id: true, status: true },
      });
      if (!version) return { outcome: "versionGone" as const };
      if (version.status !== "collecting") {
        return { outcome: "notCollecting" as const, status: version.status };
      }

      await tx.corpusSample.createMany({
        data: samples.map((sample) => ({
          tenantId: agent.tenantId,
          corpusVersionId: version.id,
          agentId: agent.id,
          timestamp: new Date(sample.timestamp),
          eventType: sample.eventType,
          event: sample.event,
        })),
      });
      const updated = await tx.$queryRaw<{ sample_count: number }[]>`
        UPDATE corpus_versions SET sample_count = sample_count + ${samples.length}
        WHERE id = ${version.id} AND status = 'collecting'
        RETURNING sample_count`;
      // Returning here would commit the samples: throw to roll them back.
      if (updated.length === 0) throw new VersionNotCollectingError();
      return { outcome: "accepted" as const, totalSamples: updated[0].sample_count };
    });
  } catch (error) {
    if (error instanceof VersionNotCollectingError) {
      const current = await db.corpusVersion.findUnique({ where: key, select: { status: true } });
      return current
        ? { outcome: "notCollecting", status: current.status }
        : { outcome: "versionGone" };
    }
    // The version (or its tenant) was deleted between the check and the insert.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") return { outcome: "versionGone" };
    throw error;
  }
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
  db: PrismaClient,
  tenantId: string,
  versionNumber: number,
  now: Date = new Date()
): Promise<ClaimForFinalizeResult> {
  const where = { tenantId_version: { tenantId, version: versionNumber } };
  const version = await db.corpusVersion.findUnique({ where, select: { id: true, status: true } });
  if (!version) return { outcome: "notFound" };

  const staleBefore = new Date(now.getTime() - FINALIZE_STALE_AFTER_MS);
  const claimed = await db.corpusVersion.updateMany({
    where: {
      id: version.id,
      OR: [
        { status: "collecting" },
        { status: "finalizing", finalizingSince: { lt: staleBefore } },
        // No stamp: claimed before the column existed, so no live finalize can own it.
        { status: "finalizing", finalizingSince: null },
      ],
    },
    data: { status: "finalizing", finalizingSince: now },
  });
  if (claimed.count === 1) return { outcome: "claimed", versionId: version.id, claimedAt: now };

  const current = await db.corpusVersion.findUnique({ where: { id: version.id }, select: { status: true } });
  return current ? { outcome: "notCollecting", status: current.status } : { outcome: "notFound" };
}

/**
 * Puts a version whose export failed back to `collecting`. Guarded on this claim's own
 * `finalizingSince`: it never reopens a finalized version, nor a claim another finalize took over.
 */
export async function reopenAfterFailedFinalize(db: PrismaClient, versionId: string, claimedAt: Date) {
  await db.corpusVersion.updateMany({
    where: { id: versionId, status: "finalizing", finalizingSince: claimedAt },
    data: { status: "collecting", finalizingSince: null },
  });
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
export async function finalizeCorpus(db: PrismaClient, request: FinalizeRequest): Promise<FinalizeCorpusOutcome> {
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
async function exportCorpusVersion(db: PrismaClient, claim: HeldClaim): Promise<ExportedCorpusVersion> {
  const samples = await db.corpusSample.findMany({
    where: { corpusVersionId: claim.versionId },
    orderBy: { timestamp: "asc" },
    select: { timestamp: true, eventType: true, event: true, agentId: true },
  });
  const exported = exportCorpus(samples);
  const exportUrl = await writeCorpusExport(claim.tenantId, claim.versionNumber, exported.bytes);
  return db.$transaction((tx) => markFinalized(tx, claim, { exportUrl, exportSha256: exported.sha256 }));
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
  tx: Prisma.TransactionClient,
  claim: HeldClaim,
  file: { exportUrl: string; exportSha256: string }
): Promise<ExportedCorpusVersion> {
  const finalized = await tx.corpusVersion.updateMany({
    where: { id: claim.versionId, status: "finalizing", finalizingSince: claim.claimedAt },
    data: { status: "finalized", collectionEnd: new Date(), ...file, finalizingSince: null },
  });
  if (finalized.count === 0) throw new FinalizeClaimLostError();

  const stored = await tx.corpusVersion.findUniqueOrThrow({
    where: { id: claim.versionId },
    select: { sampleCount: true },
  });
  const exported = { sampleCount: stored.sampleCount, ...file };
  await recordAudit(tx, {
    tenantId: claim.tenantId,
    userId: claim.userId,
    action: "corpus.version.finalize",
    resource: `corpus_versions/${claim.versionId}`,
    details: { version: claim.versionNumber, ...exported },
  });
  return exported;
}

