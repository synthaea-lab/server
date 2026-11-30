import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { exportCorpus } from "@/lib/ingest/corpus-export";

const sample = (second: number, eventType: string, event: Record<string, number>) => ({
  timestamp: new Date(`2026-01-01T00:00:0${second}Z`),
  eventType,
  event,
  agentId: "a1",
});

describe("exportCorpus", () => {
  it("writes one JSON object per sample and per line, in the order given, with the pipeline's field names", () => {
    const { bytes } = exportCorpus([sample(2, "connect", { port: 443 }), sample(1, "exec", { pid: 7 })]);

    expect(bytes.toString("utf-8")).toBe(
      '{"timestamp":"2026-01-01T00:00:02.000Z","event_type":"connect","event":{"port":443},"agent_id":"a1"}\n' +
        '{"timestamp":"2026-01-01T00:00:01.000Z","event_type":"exec","event":{"pid":7},"agent_id":"a1"}\n'
    );
  });

  it("hashes exactly the bytes it returns", () => {
    const { bytes, sha256 } = exportCorpus([sample(1, "exec", { pid: 7 })]);

    expect(sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("exports an empty version as a single newline", () => {
    const { bytes, sha256 } = exportCorpus([]);

    expect(bytes.toString("utf-8")).toBe("\n");
    expect(sha256).toBe(createHash("sha256").update("\n").digest("hex"));
  });
});
