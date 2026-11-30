import { NextRequest, NextResponse } from "next/server";
import type { Hunt } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { db } from "@/lib/db";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { HuntValidationError } from "@/lib/hunt/hunt";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
import {
  draftRuleFromHunt,
  parseGraduationRequest,
  type GraduationDetection,
  type GraduationHunt,
  type GraduationRequest,
  type GraduationResult,
} from "@/lib/hunt/graduation";
import { draftIocSetFromHunt, graduationKind, iocObservations, parseIocGraduationRequest } from "@/lib/hunt/ioc-draft";
import { countReportingHosts, getPrevalenceBatch, lookedUpKeys, prevalenceKey } from "@/lib/prevalence/prevalence";

/** The draft a request asks for: a Sigma rule with its request, or an IOC set (no options). */
type DraftRequest = { kind: "sigma"; request: GraduationRequest } | { kind: "ioc" };

/** What a draft is made from: the hunt with its parsed query, and the detections its newest run sampled. */
type GraduationSource = { hunt: GraduationHunt; detections: GraduationDetection[] };

/** The detection ids a run sampled: its JSON column holds an array of strings. */
function sampledDetectionIds(sample: unknown): string[] {
  return Array.isArray(sample) ? sample.filter((id): id is string => typeof id === "string") : [];
}

/**
 * POST /api/hunts/[id]/graduate — a draft from a saved hunt: a Sigma rule (#618) or an IOC set (#934).
 * Body: `{ platform: "linux" | "windows" | "macos", negative?: { image, cmdline, note? } }` for
 * the Sigma draft (`kind: "sigma"`, the default), `{ kind: "ioc" }` for the IOC set.
 * Answers 200 with `files` (`rules/sigma/<platform>/<slug>.yml` and `.samples.json`, or
 * `rules/ioc/<slug>.txt`, as text; the IOC set carries the fleet's prevalence of its hashes and domains as comments) and `todo` (what a person must still do), or 422 with
 * `problems` when no draft can be made. It reads the detections of the hunt's newest finished run and writes nothing:
 * the files are for a person to review and open as a PR.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const draftRequest = parseDraftRequest(await req.json().catch(() => null));
    const hunt = await prisma.hunt.findFirst({ where: { id: params.id, tenantId } });
    if (!hunt) return NextResponse.json({ error: "Hunt not found" }, { status: 404 });

    const source = await loadGraduationSource(tenantId, hunt);
    if (source instanceof NextResponse) return source;
    const result = await draft(tenantId, source, draftRequest);
    if (!result.ok) {
      const what = draftRequest.kind === "sigma" ? "rule" : "IOC set";
      return NextResponse.json({ error: `No draft ${what} can be made from this hunt`, problems: result.problems }, { status: 422 });
    }
    return NextResponse.json({ files: result.files, todo: result.todo });
  } catch (error) {
    if (error instanceof HuntValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Hunt graduate error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** Validates the body for the draft kind it names; throws `HuntValidationError`. */
function parseDraftRequest(body: unknown): DraftRequest {
  if (graduationKind(body) === "sigma") return { kind: "sigma", request: parseGraduationRequest(body) };
  parseIocGraduationRequest(body);
  return { kind: "ioc" };
}

/** The 422 for a hunt no draft can be made from, with the reason in `problems`. */
function ungraduatable(error: string, problem: string): NextResponse {
  return NextResponse.json({ error, problems: [problem] }, { status: 422 });
}

/** The hunt's query and its newest finished run's detections, or why the hunt cannot be graduated. */
async function loadGraduationSource(tenantId: string, hunt: Hunt): Promise<GraduationSource | NextResponse> {
  const run = await prisma.huntRun.findFirst({
    where: { huntId: hunt.id, tenantId, finishedAt: { not: null }, error: null },
    orderBy: { startedAt: "desc" },
  });
  if (!run) return ungraduatable("This hunt has no finished run to graduate from; run it first", "no finished run");
  // A stored query that no longer parses is the hunt's fault, not the request's.
  let query;
  try {
    query = parseSavedHuntQuery(hunt.query);
  } catch (error) {
    if (!(error instanceof HuntValidationError)) throw error;
    return ungraduatable("The hunt's stored query no longer parses; edit the hunt first", error.message);
  }
  // A draft rule or IOC set is built from detections; an event hunt's sample is events, which carry
  // no rule, severity or stored detection. Refused with the reason, not drafted from nothing.
  if (isEventQuery(query)) {
    return ungraduatable("A hunt over the event archive cannot be graduated: drafts are made from detections", "event hunt");
  }
  const detections = await prisma.detection.findMany({
    where: { tenantId, id: { in: sampledDetectionIds(run.sampleDetectionIds) } },
    select: { id: true, technique: true, severity: true, event: true, timestamp: true },
    orderBy: { timestamp: "desc" },
  });
  return {
    hunt: { id: hunt.id, name: hunt.name, description: hunt.description, version: hunt.version, query },
    detections,
  };
}

async function draft(tenantId: string, { hunt, detections }: GraduationSource, draftRequest: DraftRequest): Promise<GraduationResult> {
  if (draftRequest.kind === "sigma") return draftRuleFromHunt(hunt, detections, draftRequest.request);
  // How the fleet has seen the draft's hashes and domains goes into the file as comments.
  const observations = iocObservations(detections);
  const [hosts, found] = await Promise.all([countReportingHosts(db, tenantId), getPrevalenceBatch(db, tenantId, observations)]);
  const lookedUp = new Set(lookedUpKeys(observations).map((o) => prevalenceKey(o.kind, o.key)));
  return draftIocSetFromHunt(hunt, detections, { hosts, found, lookedUp });
}
