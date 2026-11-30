import { NextRequest, NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/access/cron-auth";
import { prisma } from "@/lib/prisma";
import { db } from "@/lib/db";
import { positiveIntFromEnv } from "@/lib/env";
import { pruneIngestStats } from "@/lib/ingest/stats";
import {
  DEFAULT_MAX_ROWS_PER_TENANT,
  DEFAULT_RETENTION_DAYS,
  prunePrevalence,
} from "@/lib/prevalence/prevalence";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * GET /api/cron/prune-prevalence
 * Scheduled job: bounds the prevalence table (issue #76). Sightings not renewed
 * for PREVALENCE_RETENTION_DAYS (default 180) go, and a tenant over
 * PREVALENCE_MAX_ROWS_PER_TENANT (default 5,000,000) loses its oldest-seen rows.
 *
 * Authentication: CRON_SECRET bearer (`verifyCronRequest`).
 */
export async function GET(req: NextRequest) {
  try {
    const denied = await verifyCronRequest(req);
    if (denied) return denied;

    const retentionDays = positiveIntFromEnv(process.env, "PREVALENCE_RETENTION_DAYS", DEFAULT_RETENTION_DAYS);
    const maxRowsPerTenant = positiveIntFromEnv(process.env, "PREVALENCE_MAX_ROWS_PER_TENANT", DEFAULT_MAX_ROWS_PER_TENANT);
    const olderThan = new Date(Date.now() - retentionDays * DAY_MS);

    const result = await prunePrevalence(db, { olderThan, maxRowsPerTenant });
    const ingestStatsExpired = await pruneIngestStats(prisma, new Date());
    return NextResponse.json({ ...result, ingestStatsExpired, retentionDays, maxRowsPerTenant, olderThan: olderThan.toISOString() });
  } catch (error) {
    console.error("Prevalence prune error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
