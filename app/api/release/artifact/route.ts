import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { binaryReleases } from "@/lib/db/schema";
import { newestRelease } from "@/lib/content/release-store";
import { authenticateAgent, type AuthenticatedAgent } from "@/lib/access/agent-auth";
import { loadReleaseArtifact, loadReleaseManifest } from "@/lib/content/release-manifest";
import { artifactResponse, hashMismatchResponse } from "@/lib/http/artifact-response";
import { parsePositiveInteger } from "@/lib/http/query";

/**
 * GET /api/release/artifact?release_version=N&path=P[&sha256=H]
 * Agent endpoint: one file of an active binary release (issue #30).
 *
 * Only paths the release's own manifest lists are served (an allowlist, not a
 * traversal filter), and only from an active release of the agent's own ring.
 * The stored file must hash to the manifest's signed value before it is sent.
 *
 * Authentication: nginx proxy secret + mTLS (see `authenticateAgent`).
 * Response: the file's bytes.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateAgent(req);
    if ("response" in auth) return auth.response;

    const { searchParams } = new URL(req.url);
    const version = parsePositiveInteger(searchParams.get("release_version"));
    if (version === undefined) {
      return NextResponse.json(
        { error: "Missing or invalid 'release_version' query parameter" },
        { status: 400 }
      );
    }
    const entryPath = searchParams.get("path");
    if (!entryPath) {
      return NextResponse.json({ error: "Missing 'path' query parameter" }, { status: 400 });
    }

    const signed = await signedHash(auth.agent, version, entryPath);
    if (typeof signed !== "string") return signed;
    const expectedSha256 = searchParams.get("sha256");
    if (expectedSha256 && expectedSha256 !== signed) {
      return hashMismatchResponse(expectedSha256, signed);
    }

    const artifact = await loadReleaseArtifact(version, entryPath, signed);
    if (!artifact.ok) {
      return NextResponse.json({ error: artifact.error }, { status: artifact.status });
    }
    return artifactResponse(artifact.bytes, { contentType: "application/octet-stream", sha256: signed });
  } catch (error) {
    console.error("Release artifact download error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * The hash the manifest of the agent's ring's active release `version` signs for `entryPath`,
 * or the refusal to serve it.
 */
async function signedHash(agent: AuthenticatedAgent, version: number, entryPath: string): Promise<string | NextResponse> {
  const release = await newestRelease(db, binaryReleases, {
    tenantId: agent.tenantId,
    ring: agent.ring,
    releaseVersion: version,
    statuses: ["active"],
  });
  if (!release) {
    return NextResponse.json({ error: "Release not available" }, { status: 404 });
  }

  const loaded = await loadReleaseManifest(release);
  if (!loaded.ok) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }
  // Own-property check: `entries` is parsed JSON, so "constructor" or
  // "__proto__" must not resolve to something inherited.
  if (!Object.hasOwn(loaded.manifest.entries, entryPath)) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
  return loaded.manifest.entries[entryPath];
}
