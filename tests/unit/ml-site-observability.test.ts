import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireTenantMember: vi.fn(),
  loadMlCalibrationObservability: vi.fn(),
}));

vi.mock("@/lib/access/admin-auth", () => ({
  requireTenantMember: mocks.requireTenantMember,
}));

vi.mock("@/lib/db", () => ({
  db: {},
}));

vi.mock("@/lib/content/ml-site-observability", async (actual) => ({
  ...(await actual<typeof import("@/lib/content/ml-site-observability")>()),
  loadMlCalibrationObservability: mocks.loadMlCalibrationObservability,
}));

import {
  evaluateMlCalibrationStatus,
  lookupDefaultModelThreshold,
  type RawSampleCoverage,
  type RawThresholdSnapshot,
} from "@/lib/content/ml-site-observability";
import { GET as getMlObservability } from "@/app/api/ml/observability/route";

const NOW = new Date("2026-12-16T12:00:00.000Z");

describe("ml-site-observability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("looks up known default thresholds and returns null for unknown models", () => {
    expect(lookupDefaultModelThreshold("correlation-gbm-linux", "0.1.0")).toBeCloseTo(-0.036506);
    expect(lookupDefaultModelThreshold("correlation-gbm-linux", "0.2.0")).toBeCloseTo(-0.02034);
    expect(lookupDefaultModelThreshold("correlation-gbm-linux", "0.3.0")).toBeCloseTo(-0.04905, 5);
    expect(lookupDefaultModelThreshold("correlation-gbm-linux", "0.4.0")).toBeCloseTo(-0.041932, 6);
    expect(lookupDefaultModelThreshold("correlation-iforest-linux", "0.1.0")).toBeCloseTo(-0.016991);
    expect(lookupDefaultModelThreshold("correlation-gbm-linux", "9.9.9")).toBeNull();
    expect(lookupDefaultModelThreshold("constructor", "toString")).toBeNull();
  });

  it("classifies held models when an admin reset hold is active without a published threshold", () => {
    const res = evaluateMlCalibrationStatus(
      "correlation-gbm-linux",
      "0.3.0",
      null,
      { modelFamily: "correlation-gbm-linux", modelVersion: "0.3.0", sampleCount: 600, hostCount: 3 },
      NOW,
      {},
      { modelFamily: "correlation-gbm-linux", modelVersion: "0.3.0", heldAt: new Date("2026-12-16T10:00:00.000Z") }
    );
    expect(res.status).toBe("held");
    expect(res.activeThreshold).toBeNull();
    expect(res.heldAt).toBe("2026-12-16T10:00:00.000Z");
    expect(res.alerts[0]).toMatch(/held after an administrator reset/);
  });

  it("classifies pending models with recent samples but no published threshold", () => {
    const coverage: RawSampleCoverage = {
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
      sampleCount: 120,
      hostCount: 1,
    };
    const res = evaluateMlCalibrationStatus(
      "correlation-gbm-linux",
      "0.2.0",
      null,
      coverage,
      NOW
    );
    expect(res.status).toBe("pending");
    expect(res.activeThreshold).toBeNull();
    expect(res.defaultThreshold).toBeCloseTo(-0.02034);
    expect(res.deltaFromDefault).toBeNull();
    expect(res.recentSampleCount).toBe(120);
    expect(res.recentHostCount).toBe(1);
    expect(res.alerts[0]).toContain("Awaiting initial calibration");
  });

  it("classifies a fresh, low-drift calibration as healthy", () => {
    const published: RawThresholdSnapshot = {
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
      threshold: -0.028,
      processCount: 2400,
      hostsCovered: 5,
      calibratedAt: new Date("2026-12-15T12:00:00.000Z"),
    };
    const res = evaluateMlCalibrationStatus(
      "correlation-gbm-linux",
      "0.2.0",
      published,
      { modelFamily: "correlation-gbm-linux", modelVersion: "0.2.0", sampleCount: 3100, hostCount: 5 },
      NOW
    );
    expect(res.status).toBe("healthy");
    expect(res.deltaFromDefault).toBeCloseTo(-0.028 - -0.02034, 6);
    expect(res.ageHours).toBe(24);
    expect(res.alerts).toEqual([]);
  });

  it("flags drifted thresholds exceeding the drift alert delta", () => {
    const published: RawThresholdSnapshot = {
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.2.0",
      threshold: -0.065,
      processCount: 1800,
      hostsCovered: 4,
      calibratedAt: new Date("2026-12-15T12:00:00.000Z"),
    };
    const res = evaluateMlCalibrationStatus(
      "correlation-gbm-linux",
      "0.2.0",
      published,
      null,
      NOW
    );
    expect(res.status).toBe("drifted");
    expect(res.alerts.some((a) => a.includes("Threshold drifted"))).toBe(true);
  });

  it("flags expiring calibrations within 48 hours of the 14-day TTL", () => {
    const published: RawThresholdSnapshot = {
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.1.0",
      threshold: -0.04,
      processCount: 1500,
      hostsCovered: 3,
      calibratedAt: new Date("2026-12-03T12:00:00.000Z"), // 13 days old -> 24h left
    };
    const res = evaluateMlCalibrationStatus(
      "correlation-gbm-linux",
      "0.1.0",
      published,
      null,
      NOW
    );
    expect(res.status).toBe("expiring");
    expect(res.alerts.some((a) => a.includes("expires in 24h"))).toBe(true);
  });

  it("flags expired calibrations past 14 days and surfaces both expiry and drift alerts", () => {
    const published: RawThresholdSnapshot = {
      modelFamily: "correlation-gbm-linux",
      modelVersion: "0.1.0",
      threshold: -0.08,
      processCount: 1500,
      hostsCovered: 3,
      calibratedAt: new Date("2026-12-01T12:00:00.000Z"), // 15 days old
    };
    const res = evaluateMlCalibrationStatus(
      "correlation-gbm-linux",
      "0.1.0",
      published,
      null,
      NOW
    );
    expect(res.status).toBe("expired");
    expect(res.alerts.length).toBe(2);
    expect(res.alerts[0]).toContain("Calibration expired");
    expect(res.alerts[1]).toContain("Threshold drifted");
  });

  it("GET /api/ml/observability rejects unauthenticated requests", async () => {
    mocks.requireTenantMember.mockReturnValue({
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const req = new NextRequest("http://localhost:3000/api/ml/observability");
    const res = await getMlObservability(req);
    expect(res.status).toBe(401);
    expect(mocks.loadMlCalibrationObservability).not.toHaveBeenCalled();
  });

  it("GET /api/ml/observability returns tenant-scoped observability payload", async () => {
    mocks.requireTenantMember.mockReturnValue({
      tenantId: "tenant-alpha",
      userId: "user-1",
      role: "admin",
    });
    const payload = {
      evaluatedAt: NOW.toISOString(),
      retentionDays: 14,
      ttlDays: 14,
      driftAlertDelta: 0.025,
      summary: { total: 1, healthy: 1, drifted: 0, expiring: 0, expired: 0, pending: 0 },
      models: [],
    };
    mocks.loadMlCalibrationObservability.mockResolvedValue(payload);

    const req = new NextRequest("http://localhost:3000/api/ml/observability");
    const res = await getMlObservability(req);
    expect(res.status).toBe(200);
    expect(mocks.loadMlCalibrationObservability).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-alpha",
      expect.any(Date),
      { retentionDays: 14 }
    );
    expect(await res.json()).toEqual(payload);
  });
});
