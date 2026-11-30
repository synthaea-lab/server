import { NextRequest, NextResponse } from "next/server";
import { authenticateAgent, type AuthenticatedAgent } from "@/lib/access/agent-auth";
import { loadActiveManifest } from "@/lib/content/active-manifest";
import { artifactFile } from "@/lib/content/storage-paths";
import { artifactContentType, artifactResponse, hashMismatchResponse } from "@/lib/http/artifact-response";
import { isFileNotFound } from "@/lib/errors";
import fs from "fs/promises";
import crypto from "crypto";

/**
 * GET /api/content/artifact?path={path}[&sha256={hex}]
 * Agent endpoint: Download one content artifact (rule, model, policy)
 *
 * Only paths listed in the agent's own active manifest are served (an
 * allowlist, not a traversal filter): `storage/artifacts` holds every tenant's
 * and ring's files, so a bare path lookup would let any enrolled agent read
 * another tenant's content or a ring's unreleased files. The store is keyed
 * by content hash (#804), not by `path` — the manifest entry's `sha256` says
 * where to read the bytes from, and that is also checked against what is
 * actually on disk before it is sent.
 *
 * Authentication: nginx proxy secret + mTLS + enrolled agent (`authenticateAgent`)
 * Query params:
 * - path: Artifact path as the manifest lists it (e.g., "rules/beacon.sigma")
 * - sha256: Optional expected hash (hex); must equal the manifest's
 *
 * Response: Binary artifact with Content-Type header
 */
export async function GET(req: NextRequest) {
  try {
    const authenticated = await authenticateAgent(req);
    if ("response" in authenticated) return authenticated.response;

    const { searchParams } = new URL(req.url);
    const artifactPath = searchParams.get("path");
    if (!artifactPath) {
      return NextResponse.json({ error: "Missing 'path' query parameter" }, { status: 400 });
    }

    const listed = await listedHash(authenticated.agent, artifactPath, searchParams.get("sha256"));
    if (typeof listed !== "string") return listed;
    return await storedArtifact(artifactPath, listed);
  } catch (error) {
    console.error("Content artifact download error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** The hash the agent's active manifest lists for `artifactPath`, or the refusal to serve it. */
async function listedHash(
  agent: AuthenticatedAgent,
  artifactPath: string,
  expectedSha256: string | null
): Promise<string | NextResponse> {
  const active = await loadActiveManifest(agent);
  if (!active.ok) {
    return NextResponse.json({ error: active.error }, { status: active.status });
  }
  const entry = active.manifest.entries.find((listedEntry) => listedEntry.path === artifactPath);
  if (!entry) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
  if (expectedSha256 && expectedSha256 !== entry.sha256) {
    return hashMismatchResponse(expectedSha256, entry.sha256);
  }
  return entry.sha256;
}

/** The stored bytes of a listed artifact, sent only if they still hash to the manifest's value. */
async function storedArtifact(artifactPath: string, sha256: string): Promise<NextResponse> {
  // The manifest is signed but its entry paths are not trusted as filesystem
  // paths: keep the traversal guard as defense in depth.
  if (artifactPath.includes("..") || artifactPath.startsWith("/")) {
    return NextResponse.json({ error: "Invalid artifact path" }, { status: 400 });
  }

  // TODO: Fetch from object store in production
  // For now, serve from local filesystem (dev only)
  const bytes = await readIfPresent(artifactFile(sha256));
  if (!bytes) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }

  const actualSha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== sha256) {
    console.error(
      `Stored artifact ${artifactPath} does not match the manifest: expected ${sha256}, got ${actualSha256}`
    );
    return NextResponse.json({ error: "Stored artifact failed integrity check" }, { status: 502 });
  }
  return artifactResponse(bytes, { contentType: artifactContentType(artifactPath), sha256: actualSha256 });
}

/** A file's bytes, or `undefined` when there is no such file. */
async function readIfPresent(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}
