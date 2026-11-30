import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { damageManifestOf } from "@/lib/ingest/damage-manifest";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { NotFound, route } from "@/lib/http/handler";
import { loadCaseDetail } from "@/lib/cases/detail";
import { CaseStatusChangeSchema, changeCaseStatus } from "@/lib/cases/status-change";

/**
 * GET /api/cases/[id]
 *
 * Response: { case, detections, narrative: (CaseNarrative & { stale }) | null,
 *             prevalence: { [detectionId]: { lines, omitted } },
 *             damageManifest: { files, truncated } }
 *
 * `damageManifest` is the files the case's ransomware detections (T1486) say their process
 * renamed or deleted, for a restoration scope (issue #82); empty for any other case.
 *
 * `prevalence` is the fleet triage fact for what each detection's event touched
 * (issue #76): "seen on N hosts, first <date>", rarest first.
 *
 * `stale` is derived, not stored: true when a detection was attached to the
 * case after the latest narrative was generated.
 */
export const GET = route(
  "GET /api/cases/[id]",
  async (req: NextRequest, { params }: { params: { id: string } }) => {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const detail = await loadCaseDetail(prisma, tenantId, params.id);
    if (!detail) throw new NotFound("Case not found");

    return NextResponse.json({ ...detail, damageManifest: damageManifestOf(detail.detections) });
  }
);

/**
 * PATCH { status }: an analyst's verdict on the case (open, investigating, resolved,
 * false_positive), recorded in the audit log with the status it replaced. Any member of the tenant
 * may set it: triage is the job of every analyst, not an administrative change.
 *
 * Response: { status, changed }; `changed` is false when the case already had that status.
 */
export const PATCH = route(
  "PATCH /api/cases/[id]",
  async (req: NextRequest, { params }: { params: { id: string } }) => {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { status } = CaseStatusChangeSchema.parse(await req.json().catch(() => null));
    const outcome = await changeCaseStatus(prisma, { ...authed, kind: "case", id: params.id, status });
    if (!outcome.found) throw new NotFound("Case not found");
    return NextResponse.json({ status: outcome.to, changed: outcome.changed });
  }
);
