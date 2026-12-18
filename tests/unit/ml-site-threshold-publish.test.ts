import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Executor } from "@/lib/db";
import type { SnapshotSigner } from "@/lib/content/snapshot-manifest";
import {
  SiteCalibrationManifest,
  verifySiteCalibrationManifest,
} from "@/lib/content/ml-site-calibration";
import {
  DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS,
  DEFAULT_ML_MODEL_FAMILY,
  DEFAULT_ML_MODEL_VERSION,
  MAX_ML_SCORE_BATCH,
  MlScoreBatchPayload,
  MlThresholdQuery,
  mlCalibrationParamsFromEnv,
  publishSiteThreshold,
} from "@/lib/content/ml-site-threshold-publish";

function makeTestSigner(): { signer: SnapshotSigner; publicKeyRaw: Uint8Array } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const publicKeyRaw = new Uint8Array(spkiDer.subarray(spkiDer.length - 32));
  const signer: SnapshotSigner = {
    publicKey(): Uint8Array {
      return publicKeyRaw;
    },
    async sign(payload: Uint8Array): Promise<Uint8Array> {
      return new Uint8Array(edSign(null, Buffer.from(payload), privateKey));
    },
  };
  return { signer, publicKeyRaw };
}

type MockDbState = {
  held?: boolean;
  previous: { calibratedAt: Date }[];
  samples: { hostId: string; pid: number; generation: number | null; score: number }[];
  upserted: Record<string, unknown>[];
};

function makeMockDb(state: MockDbState): Executor {
  let selectCall = 0;
  const db = {
    select: vi.fn(() => {
      const idx = selectCall++;
      if (idx === 0) {
        return {
          from: () => ({
            where: async () => (state.held ? [{ id: "hold-1" }] : []),
          }),
        };
      }
      if (idx === 1) {
        return {
          from: () => ({
            where: async () => state.previous,
          }),
        };
      }
      if (idx === 2) {
        return {
          from: () => ({
            where: () => ({
              as: () => ({
                hostId: "hostId",
                pid: "pid",
                generation: "generation",
                score: "score",
                rn: "rn",
              }),
            }),
          }),
        };
      }
      return {
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => state.samples,
            }),
          }),
        }),
      };
    }),
    insert: vi.fn(() => ({
      values: (row: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          state.upserted.push(row);
        },
      }),
    })),
  };
  return db as unknown as Executor;
}

describe("MlScoreBatchPayload & MlThresholdQuery validation", () => {
  it("accepts a valid score batch and rejects malformed or oversized ones", () => {
    const valid = MlScoreBatchPayload.safeParse({
      model_family: "correlation-gbm-linux",
      model_version: "0.1.0",
      samples: [
        { pid: 100, generation: 1, score: 0.08 },
        { pid: 101, generation: null, score: 0.05 },
        { pid: 102, score: -0.02 },
      ],
    });
    expect(valid.success).toBe(true);

    expect(
      MlScoreBatchPayload.safeParse({
        model_family: "correlation-gbm-linux",
        model_version: "0.1.0",
        samples: [],
      }).success
    ).toBe(false);

    expect(
      MlScoreBatchPayload.safeParse({
        model_family: "../evil",
        model_version: "0.1.0",
        samples: [{ pid: 1, score: 0.1 }],
      }).success
    ).toBe(false);

    expect(
      MlScoreBatchPayload.safeParse({
        model_family: "correlation-gbm-linux",
        model_version: "0.1.0",
        samples: [{ pid: 1, score: Number.NaN }],
      }).success
    ).toBe(false);

    const tooMany = Array.from({ length: MAX_ML_SCORE_BATCH + 1 }, (_, i) => ({
      pid: i + 1,
      score: 0.1,
    }));
    expect(
      MlScoreBatchPayload.safeParse({
        model_family: "correlation-gbm-linux",
        model_version: "0.1.0",
        samples: tooMany,
      }).success
    ).toBe(false);
  });

  it("fills default model family and version in MlThresholdQuery", () => {
    expect(MlThresholdQuery.parse({})).toEqual({
      model_family: DEFAULT_ML_MODEL_FAMILY,
      model_version: DEFAULT_ML_MODEL_VERSION,
    });
    expect(MlThresholdQuery.safeParse({ model_family: "bad/name" }).success).toBe(false);
  });
});

describe("mlCalibrationParamsFromEnv", () => {
  it("returns defaults when unset and overrides when valid", () => {
    expect(mlCalibrationParamsFromEnv({})).toEqual(DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS);
    expect(
      mlCalibrationParamsFromEnv({
        ML_CALIBRATION_FP_BUDGET: "2.5",
        ML_CALIBRATION_BENIGN_RATE_PER_DAY: "2000",
        ML_CALIBRATION_MIN_PROCESSES: "1000",
        ML_CALIBRATION_MIN_HOSTS_COVERED: "3",
        ML_CALIBRATION_RETENTION_DAYS: "7",
        ML_CALIBRATION_MAX_SAMPLES: "50000",
      })
    ).toMatchObject({
      fpBudget: 2.5,
      benignRatePerDay: 2000,
      minProcesses: 1000,
      minHostsCovered: 3,
      retentionDays: 7,
      maxSamples: 50000,
    });
  });

  it("throws on invalid integer or non-positive values", () => {
    expect(() => mlCalibrationParamsFromEnv({ ML_CALIBRATION_MIN_PROCESSES: "1.5" })).toThrow(
      "ML_CALIBRATION_MIN_PROCESSES must be a positive integer"
    );
    expect(() => mlCalibrationParamsFromEnv({ ML_CALIBRATION_RETENTION_DAYS: "0" })).toThrow(
      "ML_CALIBRATION_RETENTION_DAYS"
    );
  });
});

describe("publishSiteThreshold", () => {
  it("skips when an administrator reset hold is active and respectHold is true", async () => {
    const { signer } = makeTestSigner();
    const state: MockDbState = { held: true, previous: [], samples: [], upserted: [] };
    const outcome = await publishSiteThreshold(
      makeMockDb(state),
      "tenant-1",
      "correlation-gbm-linux",
      "0.3.0",
      signer,
      new Date("2026-12-18T12:00:00Z")
    );
    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toMatch(/held by an administrator reset/);
    }
    expect(state.upserted).toHaveLength(0);
  });

  it("calibrates, Ed25519-signs, and upserts a verifiable manifest", async () => {
    const { signer, publicKeyRaw } = makeTestSigner();
    const samples = Array.from({ length: 600 }, (_, i) => ({
      hostId: i % 2 === 0 ? "host-a" : "host-b",
      pid: 1000 + i,
      generation: 1,
      score: -0.02 + (i / 600) * 0.2,
    }));
    const state: MockDbState = { previous: [], samples, upserted: [] };
    const now = new Date("2026-12-15T12:00:00Z");

    const outcome = await publishSiteThreshold(
      makeMockDb(state),
      "tenant-1",
      "correlation-gbm-linux",
      "0.1.0",
      signer,
      now
    );

    expect(outcome.status).toBe("published");
    if (outcome.status === "published") {
      expect(outcome.hostsCovered).toBe(2);
      expect(outcome.processCount).toBe(600);
      expect(outcome.calibratedAt).toBe(Math.floor(now.getTime() / 1000));
    }
    expect(state.upserted).toHaveLength(1);
    const storedManifest = SiteCalibrationManifest.parse(state.upserted[0].manifest);
    expect(verifySiteCalibrationManifest(storedManifest, publicKeyRaw)).toBe(true);
  });

  it("skips without writing when host or process coverage is insufficient", async () => {
    const { signer } = makeTestSigner();
    const state: MockDbState = {
      previous: [],
      samples: Array.from({ length: 600 }, (_, i) => ({
        hostId: "only-one-host",
        pid: i + 1,
        generation: 1,
        score: 0.05,
      })),
      upserted: [],
    };

    const outcome = await publishSiteThreshold(
      makeMockDb(state),
      "tenant-1",
      "correlation-gbm-linux",
      "0.1.0",
      signer,
      new Date("2026-12-15T12:00:00Z")
    );

    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toMatch(/insufficient host coverage/);
    }
    expect(state.upserted).toHaveLength(0);
  });

  it("skips when calibrated_at is not strictly later than the stored threshold", async () => {
    const { signer } = makeTestSigner();
    const now = new Date("2026-12-15T12:00:00Z");
    const state: MockDbState = {
      previous: [{ calibratedAt: now }],
      samples: [],
      upserted: [],
    };

    const outcome = await publishSiteThreshold(
      makeMockDb(state),
      "tenant-1",
      "correlation-gbm-linux",
      "0.1.0",
      signer,
      now
    );

    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toMatch(/not later than/);
    }
    expect(state.upserted).toHaveLength(0);
  });

  it("enforces default-threshold drift bounds when called with mlCalibrationParamsFromEnv({})", async () => {
    const { signer } = makeTestSigner();
    const samples: MockDbState["samples"] = [];
    for (let h = 0; h < 3; h += 1) {
      for (let i = 0; i < 200; i += 1) {
        samples.push({
          hostId: `host-${h}`,
          pid: i + 1,
          generation: 1,
          // Strongly poisoned benign scores far below correlation-gbm-linux:0.1.0 default (-0.036506)
          score: -0.45,
        });
      }
    }
    const state: MockDbState = { previous: [], samples, upserted: [] };

    const outcome = await publishSiteThreshold(
      makeMockDb(state),
      "tenant-1",
      "correlation-gbm-linux",
      "0.1.0",
      signer,
      new Date("2026-12-15T12:00:00Z"),
      mlCalibrationParamsFromEnv({})
    );

    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toMatch(/outside safety bounds/);
    }
    expect(state.upserted).toHaveLength(0);
  });

  it("fails closed without querying DB when no default threshold is registered for the model", async () => {
    const { signer } = makeTestSigner();
    const state: MockDbState = { previous: [], samples: [], upserted: [] };
    const db = makeMockDb(state);

    const outcome = await publishSiteThreshold(
      db,
      "tenant-1",
      "unregistered-model",
      "9.9.9",
      signer,
      new Date("2026-12-15T12:00:00Z"),
      mlCalibrationParamsFromEnv({})
    );

    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toMatch(/no shipped default threshold registered/);
    }
    expect(db.select).not.toHaveBeenCalled();
    expect(state.upserted).toHaveLength(0);
  });
});
