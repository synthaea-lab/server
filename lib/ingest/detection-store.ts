import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { db as drizzleDb } from "@/lib/db";
import type { AuthenticatedAgent } from "@/lib/access/agent-auth";
import { extractObservations, recordObservations } from "@/lib/prevalence/prevalence";
import type { StoredDetectionPayload } from "@/lib/ingest/detection-payload";

/**
 * Stores one detection an agent sent (`POST /api/ingest/detection`), idempotently when the agent
 * keys it: what the route answers and counts is decided from the returned outcome.
 */

/** The agent's retry key, and the hash of the body it came with, to tell a replay from a reuse. */
export type IngestKey = { id: string; payloadHash: string };

/**
 * - `stored`: a new detection was written;
 * - `replayed`: its key was already stored with the same body, so the server already has it;
 * - `keyConflict`: its key was already stored with a different body.
 */
export type DetectionStoreOutcome =
  | { kind: "stored" }
  | { kind: "replayed" }
  | { kind: "keyConflict" };

type Agent = Pick<AuthenticatedAgent, "id" | "tenantId">;

/** Prisma's code for a unique constraint violation. */
const UNIQUE_VIOLATION_CODE = "P2002";

/**
 * The retry key of `rawKey` (the `Idempotency-Key` header), `null` when the agent sent none.
 * Throws a `ZodError` for a key that is not a UUID.
 */
export function parseIngestKey(rawKey: string | null, body: unknown): IngestKey | null {
  if (rawKey === null) return null;
  return {
    id: z.string().uuid().parse(rawKey),
    payloadHash: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
  };
}

/** Writes `detection` for `agent`, then its prevalence and the agent's last-seen time. */
export async function storeDetection(
  db: PrismaClient,
  agent: Agent,
  detection: StoredDetectionPayload,
  key: IngestKey | null
): Promise<DetectionStoreOutcome> {
  try {
    await insertDetection(db, agent, detection, key);
  } catch (error) {
    if (key === null || !isUniqueViolation(error)) throw error;
    return settleKeyCollision(db, agent, key);
  }
  logEvidenceCut(agent, detection);
  await recordPrevalence(agent, detection);
  await touchLastSeen(db, agent);
  return { kind: "stored" };
}

async function insertDetection(
  db: PrismaClient,
  agent: Agent,
  detection: StoredDetectionPayload,
  key: IngestKey | null
): Promise<void> {
  await db.detection.create({
    data: {
      tenantId: agent.tenantId,
      agentId: agent.id,
      ingestId: key?.id ?? null,
      ingestPayloadHash: key?.payloadHash ?? null,
      timestamp: detection.timestamp,
      technique: detection.technique,
      severity: detection.severity,
      event: detection.event,
      meta: detection.meta,
    },
  });
}

/** A key already stored: a replay of the same body, or a reuse for a different one. */
async function settleKeyCollision(
  db: PrismaClient,
  agent: Agent,
  key: IngestKey
): Promise<DetectionStoreOutcome> {
  const existing = await db.detection.findUnique({
    where: { agentId_ingestId: { agentId: agent.id, ingestId: key.id } },
    select: { ingestPayloadHash: true },
  });
  if (!existing || existing.ingestPayloadHash !== key.payloadHash) return { kind: "keyConflict" };
  await touchLastSeen(db, agent);
  return { kind: "replayed" };
}

/**
 * A cut is otherwise visible only on the stored row: say which agent sends padded or oversized
 * evidence, with the counts and never the payload (#1060).
 */
function logEvidenceCut(agent: Agent, detection: StoredDetectionPayload): void {
  if (!detection.meta.events_cut) return;
  console.warn("Detection evidence cut:", JSON.stringify({
    agentId: agent.id,
    tenantId: agent.tenantId,
    ...detection.meta.events_cut,
  }));
}

/**
 * Fleet prevalence (issue #76). Best effort: the detection is already stored, and a counter
 * failure must not make the agent retry and duplicate it.
 */
async function recordPrevalence(agent: Agent, detection: StoredDetectionPayload): Promise<void> {
  try {
    // Prevalence has moved to Drizzle; the rest of this store has not yet.
    await recordObservations(
      drizzleDb,
      agent.tenantId,
      agent.id,
      detection.timestamp,
      extractObservations(detection.event)
    );
  } catch (error) {
    console.error("Prevalence update failed:", error);
  }
}

async function touchLastSeen(db: PrismaClient, agent: Agent): Promise<void> {
  await db.agent.update({
    where: { id: agent.id },
    data: { lastSeen: new Date() },
  });
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null
    && "code" in error && error.code === UNIQUE_VIOLATION_CODE;
}
