import { describe, expect, it } from "vitest";
import { artifactContentType, artifactResponse, hashMismatchResponse } from "@/lib/http/artifact-response";

describe("artifactContentType", () => {
  it.each([
    ["rules/beacon.sigma", "application/x-yaml"],
    ["rules/beacon.yml", "application/x-yaml"],
    ["rules/beacon.yaml", "application/x-yaml"],
    ["policies/default.json", "application/json"],
    ["models/t1.onnx", "application/octet-stream"],
    ["rules/no-extension", "application/octet-stream"],
  ])("types %s as %s", (path, contentType) => {
    expect(artifactContentType(path)).toBe(contentType);
  });
});

describe("artifactResponse", () => {
  it("sends the bytes with their type, length and hash", async () => {
    const res = artifactResponse(Buffer.from("abc"), { contentType: "application/json", sha256: "f".repeat(64) });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Content-Length")).toBe("3");
    expect(res.headers.get("X-Content-SHA256")).toBe("f".repeat(64));
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("abc");
  });
});

describe("hashMismatchResponse", () => {
  it("is a 409 naming the requested and the signed hash", async () => {
    const res = hashMismatchResponse("a", "b");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Hash mismatch", expected: "a", actual: "b" });
  });
});
