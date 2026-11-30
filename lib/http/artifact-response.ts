/**
 * The answers the two agent download routes share (`GET /api/content/artifact`,
 * `GET /api/release/artifact`): the bytes of a file whose hash was checked against its signed
 * manifest, and the refusal of a request that expected another hash.
 */
import path from "path";
import { NextResponse } from "next/server";

/** The 409 for a request whose `sha256` is not the hash the signed manifest lists. */
export function hashMismatchResponse(expected: string, actual: string): NextResponse {
  return NextResponse.json({ error: "Hash mismatch", expected, actual }, { status: 409 });
}

/** A verified file's bytes, with the hash the agent checks them against once more. */
export function artifactResponse(bytes: Buffer, { contentType, sha256 }: { contentType: string; sha256: string }): NextResponse {
  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": bytes.length.toString(),
      "X-Content-SHA256": sha256,
    },
  });
}

const YAML_EXTENSIONS = new Set([".sigma", ".yaml", ".yml"]);

/** The media type a content artifact is sent with, from its path's extension. */
export function artifactContentType(artifactPath: string): string {
  const extension = path.extname(artifactPath);
  if (YAML_EXTENSIONS.has(extension)) return "application/x-yaml";
  if (extension === ".json") return "application/json";
  return "application/octet-stream";
}
