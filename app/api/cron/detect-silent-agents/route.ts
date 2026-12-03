import { NextRequest, NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/access/cron-auth";
import { db } from "@/lib/db";
import { agents as agentsTable, cases } from "@/lib/db/schema";
import {
  caseNamesAgent,
  findActiveCasesNamingAgents,
  silentCaseDescription,
  silentCaseTitle,
} from "@/lib/cases/silent-agent-case";
import { SILENCE_THRESHOLD_MS } from "@/lib/fleet/health";
import { silentSince } from "@/lib/fleet/silence";

export async function GET(req: NextRequest) {
  try {
    const denied = await verifyCronRequest(req);
    if (denied) {
      return denied;
    }

    const threshold = new Date(Date.now() - SILENCE_THRESHOLD_MS);

    // Find silent agents
    const silentAgents = await db.select().from(agentsTable).where(silentSince(threshold));

    const byTenant = new Map<string, typeof silentAgents>();
    for (const agent of silentAgents) {
      byTenant.set(agent.tenantId, [...(byTenant.get(agent.tenantId) ?? []), agent]);
    }

    let casesCreated = 0;

    // Open one case per silent agent that no active (open or investigating) case names yet. A case opened in this run
    // joins the list, so the agents after it are checked against it as well.
    for (const [tenantId, agents] of Array.from(byTenant.entries())) {
      const active = await findActiveCasesNamingAgents(db, tenantId, agents);
      for (const agent of agents) {
        if (active.some((c) => caseNamesAgent(c, agent))) continue;
        const [created] = await db
          .insert(cases)
          .values({
            tenantId,
            title: silentCaseTitle(agent),
            description: silentCaseDescription(agent),
            severity: "high",
            status: "open",
          })
          .returning({ id: cases.id, title: cases.title, description: cases.description });
        active.push(created);
        casesCreated++;
      }
    }

    return NextResponse.json({
      silentAgents: silentAgents.length,
      casesCreated,
      threshold: threshold.toISOString(),
    });
  } catch (error) {
    console.error("Silent agent detection error:", error);

    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
