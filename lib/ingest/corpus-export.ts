import { createHash } from "crypto";

/** One stored corpus sample, as the export reads it. */
export interface CorpusExportSample {
  timestamp: Date;
  eventType: string;
  /** The stored `jsonb` event, written out as it is. */
  event: unknown;
  agentId: string;
}

export interface CorpusExport {
  /** The JSONL file: one JSON object per sample and per line, each line ending in `\n`. */
  bytes: Buffer;
  /** Hex SHA-256 of `bytes`, the hash the version row records for the file. */
  sha256: string;
}

/**
 * The JSONL export of a corpus version's samples, in the order given, with the field names the
 * training pipeline reads (`event_type`, `agent_id`). Hashed from the buffer that is written, so
 * the recorded hash is that of the file without reading it back. Pure.
 */
export function exportCorpus(samples: CorpusExportSample[]): CorpusExport {
  const lines = samples.map((sample) =>
    JSON.stringify({
      timestamp: sample.timestamp.toISOString(),
      event_type: sample.eventType,
      event: sample.event,
      agent_id: sample.agentId,
    })
  );
  const bytes = Buffer.from(lines.join("\n") + "\n", "utf-8");
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}
