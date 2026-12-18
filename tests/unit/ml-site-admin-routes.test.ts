import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireTenantAdmin: vi.fn(),
  loadSnapshotSigner: vi.fn(),
  publishSiteThreshold: vi.fn(),
  deleteSiteThreshold: vi.fn(),
  setSiteCalibrationHold: vi.fn(),
  clearSiteCalibrationHold: vi.fn(),
  takeMlSiteThresholdLock: vi.fn(),
  recordAudit: vi.fn(),
  dbTransaction: vi.fn(),
}));

vi.mock("@/lib/access/admin-auth", () => ({
  requireTenantAdmin: mocks.requireTenantAdmin,
}));

vi.mock("@/lib/content/snapshot-manifest", () => ({
  loadSnapshotSigner: mocks.loadSnapshotSigner,
}));

vi.mock("@/lib/audit", () => ({
  recordAudit: mocks.recordAudit,
}));

vi.mock("@/lib/db", () => ({
  db: {
    transaction: mocks.dbTransaction,
  },
}));

vi.mock("@/lib/content/ml-site-threshold-publish", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/content/ml-site-threshold-publish")>();
  return {
    ...actual,
    publishSiteThreshold: mocks.publishSiteThreshold,
    deleteSiteThreshold: mocks.deleteSiteThreshold,
    setSiteCalibrationHold: mocks.setSiteCalibrationHold,
    clearSiteCalibrationHold: mocks.clearSiteCalibrationHold,
    takeMlSiteThresholdLock: mocks.takeMlSiteThresholdLock,
  };
});

import { POST as recalibratePost } from "@/app/api/ml/observability/recalibrate/route";
import { POST as resetPost } from "@/app/api/ml/observability/reset/route";

function jsonReq(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/ml/observability/recalibrate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordAudit.mockResolvedValue(undefined);
    mocks.takeMlSiteThresholdLock.mockResolvedValue(undefined);
    mocks.setSiteCalibrationHold.mockResolvedValue(undefined);
    mocks.clearSiteCalibrationHold.mockResolvedValue({ cleared: true });
    mocks.dbTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ isTx: true })
    );
  });

  it("returns 401/403 from requireTenantAdmin before reading body or running calibration", async () => {
    mocks.requireTenantAdmin.mockResolvedValueOnce({
      response: NextResponse.json({ error: "Authentication required" }, { status: 401 }),
    });
    const res401 = await recalibratePost(
      jsonReq("http://localhost/api/ml/observability/recalibrate", {})
    );
    expect(res401.status).toBe(401);

    mocks.requireTenantAdmin.mockResolvedValueOnce({
      response: NextResponse.json({ error: "Admin role required" }, { status: 403 }),
    });
    const res403 = await recalibratePost(
      jsonReq("http://localhost/api/ml/observability/recalibrate", {})
    );
    expect(res403.status).toBe(403);
    expect(mocks.publishSiteThreshold).not.toHaveBeenCalled();
  });

  it("rejects empty, camelCase, or invalid model identifiers with 400", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    for (const payload of [
      {},
      { modelFamily: "correlation-gbm-linux", modelVersion: "0.2.0" },
      { model_family: "../evil", model_version: "0.1.0" },
    ]) {
      const res = await recalibratePost(
        jsonReq("http://localhost/api/ml/observability/recalibrate", payload)
      );
      expect(res.status).toBe(400);
    }
    expect(mocks.publishSiteThreshold).not.toHaveBeenCalled();
  });

  it("returns 503 when snapshot signer is not configured", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    mocks.loadSnapshotSigner.mockReturnValue(null);
    const res = await recalibratePost(
      jsonReq("http://localhost/api/ml/observability/recalibrate", {
        model_family: "correlation-gbm-linux",
        model_version: "0.2.0",
      })
    );
    expect(res.status).toBe(503);
    expect(mocks.publishSiteThreshold).not.toHaveBeenCalled();
  });

  it("publishes threshold and records audit for an admin", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    const fakeSigner = { sign: vi.fn(), publicKey: vi.fn() };
    mocks.loadSnapshotSigner.mockReturnValue(fakeSigner);
    mocks.publishSiteThreshold.mockResolvedValue({
      status: "published",
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
      threshold: -0.021,
      processCount: 1500,
      hostsCovered: 4,
      calibratedAt: 1797400000,
    });

    const res = await recalibratePost(
      jsonReq("http://localhost/api/ml/observability/recalibrate", {
        model_family: "correlation-gbm-linux",
        model_version: "0.2.0",
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.outcome.status).toBe("published");
    expect(body.outcome.threshold).toBe(-0.021);
    expect(mocks.takeMlSiteThresholdLock).toHaveBeenCalledWith(
      { isTx: true },
      "t1",
      "correlation-gbm-linux",
      "0.2.0"
    );
    expect(mocks.takeMlSiteThresholdLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.clearSiteCalibrationHold.mock.invocationCallOrder[0]
    );
    expect(mocks.clearSiteCalibrationHold).toHaveBeenCalledWith(
      { isTx: true },
      "t1",
      "correlation-gbm-linux",
      "0.2.0"
    );
    expect(mocks.clearSiteCalibrationHold.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.publishSiteThreshold.mock.invocationCallOrder[0]
    );
    expect(mocks.publishSiteThreshold).toHaveBeenCalledWith(
      expect.anything(),
      "t1",
      "correlation-gbm-linux",
      "0.2.0",
      fakeSigner,
      expect.any(Date),
      expect.any(Object)
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: "t1",
        userId: "u1",
        action: "ml.calibration.recalibrate",
      })
    );
  });

  it("returns 200 and audits when recalibration is skipped", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    mocks.loadSnapshotSigner.mockReturnValue({ sign: vi.fn(), publicKey: vi.fn() });
    mocks.publishSiteThreshold.mockResolvedValue({
      status: "skipped",
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
      reason: "insufficient host coverage",
    });

    const res = await recalibratePost(
      jsonReq("http://localhost/api/ml/observability/recalibrate", {
        model_family: "correlation-gbm-linux",
        model_version: "0.2.0",
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.outcome.status).toBe("skipped");
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      { isTx: true },
      expect.objectContaining({ action: "ml.calibration.recalibrate" })
    );
  });
});

describe("POST /api/ml/observability/reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordAudit.mockResolvedValue(undefined);
    mocks.takeMlSiteThresholdLock.mockResolvedValue(undefined);
    mocks.setSiteCalibrationHold.mockResolvedValue(undefined);
    mocks.clearSiteCalibrationHold.mockResolvedValue({ cleared: true });
    mocks.dbTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ isTx: true })
    );
  });

  it("returns 403 for non-admin callers", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({
      response: NextResponse.json({ error: "Admin role required" }, { status: 403 }),
    });
    const res = await resetPost(
      jsonReq("http://localhost/api/ml/observability/reset", {
        model_family: "correlation-gbm-linux",
        model_version: "0.2.0",
      })
    );
    expect(res.status).toBe(403);
    expect(mocks.deleteSiteThreshold).not.toHaveBeenCalled();
  });

  it("rejects empty, camelCase, or invalid body with 400", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    for (const payload of [
      {},
      { modelFamily: "correlation-gbm-linux", modelVersion: "0.2.0" },
      { model_family: "correlation-gbm-linux", model_version: "" },
    ]) {
      const res = await resetPost(
        jsonReq("http://localhost/api/ml/observability/reset", payload)
      );
      expect(res.status).toBe(400);
    }
    expect(mocks.deleteSiteThreshold).not.toHaveBeenCalled();
  });

  it("deletes stored site threshold and records audit inside a transaction", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    mocks.deleteSiteThreshold.mockResolvedValue({ deleted: true });

    const res = await resetPost(
      jsonReq("http://localhost/api/ml/observability/reset", {
        model_family: "correlation-gbm-linux",
        model_version: "0.2.0",
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      status: "reset",
      deleted: true,
      held: true,
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
    });
    expect(mocks.setSiteCalibrationHold).toHaveBeenCalledWith(
      { isTx: true },
      "t1",
      "correlation-gbm-linux",
      "0.2.0",
      "u1"
    );
    expect(mocks.takeMlSiteThresholdLock).toHaveBeenCalledWith(
      { isTx: true },
      "t1",
      "correlation-gbm-linux",
      "0.2.0"
    );
    expect(mocks.takeMlSiteThresholdLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteSiteThreshold.mock.invocationCallOrder[0]
    );
    expect(mocks.deleteSiteThreshold).toHaveBeenCalledWith(
      { isTx: true },
      "t1",
      "correlation-gbm-linux",
      "0.2.0"
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      { isTx: true },
      expect.objectContaining({
        tenantId: "t1",
        userId: "u1",
        action: "ml.calibration.reset",
      })
    );
  });

  it("returns deleted: false and still audits when no row exists", async () => {
    mocks.requireTenantAdmin.mockResolvedValue({ tenantId: "t1", userId: "u1" });
    mocks.deleteSiteThreshold.mockResolvedValue({ deleted: false });

    const res = await resetPost(
      jsonReq("http://localhost/api/ml/observability/reset", {
        model_family: "correlation-gbm-linux",
        model_version: "0.2.0",
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "reset",
      deleted: false,
      held: true,
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
    });
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      { isTx: true },
      expect.objectContaining({
        action: "ml.calibration.reset",
        details: expect.objectContaining({ deleted: false }),
      })
    );
  });
});
