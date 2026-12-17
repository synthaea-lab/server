import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authenticateAgent: vi.fn(),
  verifyCronRequest: vi.fn(),
  loadSnapshotSigner: vi.fn(),
  recordMlScoreSamples: vi.fn(),
  loadStoredSiteThreshold: vi.fn(),
  pruneExpiredMlScoreSamples: vi.fn(),
  listActiveMlModels: vi.fn(),
  publishSiteThreshold: vi.fn(),
  takeMlSiteThresholdLock: vi.fn(),
  tenantsSelect: vi.fn(),
  dbTransaction: vi.fn(),
}));

vi.mock("@/lib/access/agent-auth", () => ({
  authenticateAgent: mocks.authenticateAgent,
}));
vi.mock("@/lib/access/cron-auth", () => ({
  verifyCronRequest: mocks.verifyCronRequest,
}));
vi.mock("@/lib/content/snapshot-manifest", () => ({
  loadSnapshotSigner: mocks.loadSnapshotSigner,
}));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => mocks.tenantsSelect(),
    }),
    transaction: mocks.dbTransaction,
  },
}));
vi.mock("@/lib/content/ml-site-threshold-publish", async (actual) => ({
  ...(await actual<typeof import("@/lib/content/ml-site-threshold-publish")>()),
  recordMlScoreSamples: mocks.recordMlScoreSamples,
  loadStoredSiteThreshold: mocks.loadStoredSiteThreshold,
  pruneExpiredMlScoreSamples: mocks.pruneExpiredMlScoreSamples,
  listActiveMlModels: mocks.listActiveMlModels,
  publishSiteThreshold: mocks.publishSiteThreshold,
  takeMlSiteThresholdLock: mocks.takeMlSiteThresholdLock,
}));

import { POST as postScores } from "@/app/api/ml/scores/route";
import { GET as getThreshold } from "@/app/api/ml/threshold/route";
import { GET as runCalibrateCron } from "@/app/api/cron/calibrate-ml-thresholds/route";

const VALID_MANIFEST = {
  schema_version: 1,
  kind: "ml-site-threshold",
  model_family: "correlation-gbm-linux",
  model_version: "0.1.0",
  threshold: -0.0412,
  fp_budget_per_endpoint_day: 5,
  benign_baseline_rate: 1000,
  process_count: 1200,
  hosts_covered: 3,
  calibrated_at: 1797336000,
  signature: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.authenticateAgent.mockResolvedValue({
    agent: { id: "agent-42", tenantId: "tenant-9", ring: "stable" },
  });
  mocks.verifyCronRequest.mockResolvedValue(null);
  mocks.takeMlSiteThresholdLock.mockResolvedValue(undefined);
  mocks.dbTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ isTx: true })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/ml/scores", () => {
  it("returns 400 on malformed JSON", async () => {
    const req = new NextRequest("http://localhost/api/ml/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    const res = await postScores(req);
    expect(res.status).toBe(400);
    expect(mocks.recordMlScoreSamples).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid payload", async () => {
    const req = new NextRequest("http://localhost/api/ml/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model_family: "correlation-gbm-linux", model_version: "0.1.0", samples: [] }),
    });
    const res = await postScores(req);
    expect(res.status).toBe(400);
    expect(mocks.recordMlScoreSamples).not.toHaveBeenCalled();
  });

  it("records samples under the authenticated agent's tenantId and hostId", async () => {
    mocks.recordMlScoreSamples.mockResolvedValue({ accepted: 2 });
    const req = new NextRequest("http://localhost/api/ml/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model_family: "correlation-gbm-linux",
        model_version: "0.1.0",
        samples: [
          { pid: 10, generation: 1, score: 0.05 },
          { pid: 11, score: -0.01 },
        ],
      }),
    });

    const res = await postScores(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", accepted: 2 });
    expect(mocks.recordMlScoreSamples).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-9",
      "agent-42",
      expect.objectContaining({
        model_family: "correlation-gbm-linux",
        model_version: "0.1.0",
      })
    );
  });
});

describe("GET /api/ml/threshold", () => {
  it("returns 404 when no threshold has been published yet", async () => {
    mocks.loadStoredSiteThreshold.mockResolvedValue(null);
    const res = await getThreshold(new NextRequest("http://localhost/api/ml/threshold"));
    expect(res.status).toBe(404);
    expect(mocks.loadStoredSiteThreshold).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-9",
      "correlation-gbm-linux",
      "0.1.0"
    );
  });

  it("returns 400 when query parameters are invalid", async () => {
    const res = await getThreshold(
      new NextRequest("http://localhost/api/ml/threshold?model_family=../bad")
    );
    expect(res.status).toBe(400);
    expect(mocks.loadStoredSiteThreshold).not.toHaveBeenCalled();
  });

  it("returns 500 when the stored manifest fails schema validation", async () => {
    mocks.loadStoredSiteThreshold.mockResolvedValue({ corrupted: true });
    const res = await getThreshold(new NextRequest("http://localhost/api/ml/threshold"));
    expect(res.status).toBe(500);
  });

  it("returns the signed manifest when published", async () => {
    mocks.loadStoredSiteThreshold.mockResolvedValue(VALID_MANIFEST);
    const res = await getThreshold(
      new NextRequest(
        "http://localhost/api/ml/threshold?model_family=correlation-gbm-linux&model_version=0.1.0"
      )
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(VALID_MANIFEST);
  });
});

describe("GET /api/cron/calibrate-ml-thresholds", () => {
  it("returns 503 when snapshot signing is not configured", async () => {
    mocks.loadSnapshotSigner.mockReturnValue(null);
    const res = await runCalibrateCron(
      new NextRequest("http://localhost/api/cron/calibrate-ml-thresholds")
    );
    expect(res.status).toBe(503);
    expect(mocks.pruneExpiredMlScoreSamples).not.toHaveBeenCalled();
  });

  it("prunes expired samples, calibrates active models per tenant, and isolates failures", async () => {
    mocks.loadSnapshotSigner.mockReturnValue({ sign: vi.fn() });
    mocks.pruneExpiredMlScoreSamples.mockResolvedValue({ deleted: 17 });
    mocks.tenantsSelect.mockResolvedValue([{ id: "tenant-1" }, { id: "tenant-2" }]);
    mocks.listActiveMlModels
      .mockResolvedValueOnce([{ modelFamily: "correlation-gbm-linux", modelVersion: "0.1.0" }])
      .mockRejectedValueOnce(new Error("tenant-2 db glitch"));
    mocks.publishSiteThreshold.mockResolvedValue({
      status: "published",
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.1.0",
      threshold: -0.0412,
      processCount: 1200,
      hostsCovered: 3,
      calibratedAt: 1797336000,
    });

    const res = await runCalibrateCron(
      new NextRequest("http://localhost/api/cron/calibrate-ml-thresholds")
    );
    expect(res.status).toBe(200);
    expect(mocks.takeMlSiteThresholdLock).toHaveBeenCalledWith(
      { isTx: true },
      "tenant-1",
      "correlation-gbm-linux",
      "0.1.0"
    );
    expect(mocks.takeMlSiteThresholdLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.publishSiteThreshold.mock.invocationCallOrder[0]
    );
    expect(await res.json()).toEqual({
      tenants: 2,
      pruned: 17,
      results: [
        {
          tenantId: "tenant-1",
          modelFamily: "correlation-gbm-linux",
          modelVersion: "0.1.0",
          status: "published",
          threshold: -0.0412,
        },
        {
          tenantId: "tenant-2",
          status: "failed",
        },
      ],
    });
  });
});
