import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { db } from "@/lib/db";
import { authenticateAgent, type AuthenticatedAgent } from "@/lib/access/agent-auth";
import { acceptedOutcome, recordIngest, refusedOutcome, lagOf } from "@/lib/ingest/stats";
import { acceptWellFormedEvents, parseEventBatch, type AcceptedEvents } from "@/lib/ingest/event-batch";
import { aggregateSightings, recordSightings } from "@/lib/prevalence/prevalence";
import { lakeEnabled } from "@/lib/lake/store";
import { enqueueLakeBatch, eventSources } from "@/lib/lake/writer";

/**
 * POST /api/ingest/events (also served at /api/v1/ingest/events, the path
 * `transport::DEFAULT_INGEST_ENDPOINT` uses)
 * Agent endpoint: a batch of `schema::Event` from the store-and-forward spool.
 *
 * Authentication: nginx proxy secret + mTLS + enrolled agent (`authenticateAgent`).
 * Body: `{ agent_id: string | null, events: Event[] }` (`agent_id` is never
 * trusted; identity is the certificate).
 * Response: `{ accepted, batch_id }`, the shape `transport::UploadResponse` reads.
 *
 * Events are counted into fleet prevalence (issue #76). With `LAKE_DIR` set they are also queued
 * for the telemetry lake (issue #77, `lib/lake/writer.ts`); without it an accepted event
 * is not retained. The agent drops a spooled segment once it gets a 2xx, which with the lake on
 * means "durably queued", not "written to the lake".
 */
export async function POST(req: NextRequest) {
  // Known once the certificate is checked: a refusal or failure after that is counted for it (#899).
  let known: AuthenticatedAgent | null = null;
  const refuse = async (error: string, status: number, received = 0) => {
    if (known) await recordIngest(prisma, known.tenantId, known.id, "events", refusedOutcome(status, received), new Date());
    return NextResponse.json({ error }, { status });
  };
  try {
    const authenticated = await authenticateAgent(req);
    if ("response" in authenticated) return authenticated.response;
    const { agent } = authenticated;
    known = agent;

    const raw = await req.text();
    const batch = parseEventBatch(raw);
    if (!batch.ok) return refuse(batch.refusal.error, batch.refusal.status, batch.refusal.received);

    const now = new Date();
    const accepted = acceptWellFormedEvents(batch.events, eventSources(raw), now);

    // Not best effort: a batch that cannot be queued answers 5xx so the agent keeps its segment and
    // retries, instead of dropping events the lake was meant to keep. Off unless LAKE_DIR is set.
    if (lakeEnabled()) {
      await enqueueLakeBatch(prisma, { tenantId: agent.tenantId, agentId: agent.id, events: accepted.lakeEvents, receivedAt: now });
    }
    await recordAcceptedBatch(agent, { received: batch.events.length, ...accepted }, now);
    return NextResponse.json({ accepted: accepted.accepted, batch_id: randomUUID() });
  } catch (error) {
    console.error("Event ingest error:", error);
    return refuse("Internal server error", 500);
  }
}

/**
 * The bookkeeping of a queued batch: prevalence, `lastSeen` and the ingest counters. All best
 * effort: past the enqueue a 500 would make the agent resend a batch already queued.
 */
async function recordAcceptedBatch(
  agent: AuthenticatedAgent,
  batch: AcceptedEvents & { received: number },
  now: Date
): Promise<void> {
  // Like the detection route: the agent must not retry a batch over a counter failure.
  try {
    await recordSightings(db, agent.tenantId, agent.id, aggregateSightings(batch.items));
  } catch (error) {
    console.error("Prevalence update failed:", error);
  }

  try {
    await prisma.agent.update({ where: { id: agent.id }, data: { lastSeen: now } });
  } catch (error) {
    console.error("lastSeen update failed:", error);
  }

  // `recordIngest` never throws. Counted last so that a 500 above is counted as a refusal, not
  // as an accepted batch.
  const lag = lagOf(batch.items.map((item) => item.at), now);
  await recordIngest(prisma, agent.tenantId, agent.id, "events", acceptedOutcome(batch.received, batch.received - batch.accepted, lag), now);
}
