import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";

// vi.mock is hoisted above the imports, so the mock fn must be hoisted with it.
// The middleware runs in the Edge runtime, so it must not import `@/lib/auth` (the database client): it
// asks `lookupSession` (#810).
const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/lib/access/session-lookup", () => ({ lookupSession: getSession }));

/**
 * The request headers `NextResponse.next({ request: { headers } })` forwards
 * to the route: Next encodes each one as `x-middleware-request-<name>`.
 */
function forwarded(res: Response, name: string): string | null {
  return res.headers.get(`x-middleware-request-${name}`);
}

/**
 * Names of the request headers the route will see, or `null` when the
 * middleware passed the client's request through unmodified. A bare
 * `NextResponse.next()` forwards the original headers without listing them,
 * so a "header absent" check alone would pass vacuously on exactly the bug
 * under test.
 */
function forwardedNames(res: Response): string[] | null {
  const list = res.headers.get("x-middleware-override-headers");
  return list === null ? null : list.split(",").map((h) => h.trim().toLowerCase());
}

function spoofedRequest(path: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    headers: { "x-tenant-id": "victim-tenant", "x-user-id": "victim-user" },
  });
}

describe("middleware identity headers", () => {
  beforeEach(() => {
    getSession.mockReset();
  });

  it("strips client identity headers on public routes too", async () => {
    // Regression (#470 review): the public branch returned NextResponse.next()
    // with the client's headers untouched, so a public route calling
    // getTenantId would have trusted a client-chosen tenant.
    for (const path of [
      "/api/ingest/events",
      "/api/auth/session",
      "/api/health",
      "/api/release/manifest",
      "/api/release/artifact",
      "/api/release/key-rotation",
      "/api/content/manifest/canary_0",
      "/api/content/artifact",
      "/api/snapshot/manifest",
      "/api/snapshot/artifact",
      "/api/ml/scores",
      "/api/ml/threshold",
      "/api/cron/calibrate-ml-thresholds",
      "/api/v1/ingest/events",
      "/api/v1/ingest/heartbeat",
      "/api/cron/detect-silent-agents",
      "/api/cron/group-detections",
      "/api/cron/check-ring-health",
    ]) {
      const res = await middleware(spoofedRequest(path));
      const names = forwardedNames(res);
      expect(names, `${path}: request passed through unmodified`).not.toBeNull();
      expect(names, path).not.toContain("x-tenant-id");
      expect(names, path).not.toContain("x-user-id");
    }
    expect(getSession).not.toHaveBeenCalled();
  });

  it("treats the login page, the root and the public families as public, and no look-alike of them", async () => {
    for (const path of ["/login", "/", "/api/ingest/detection", "/api/auth/sign-in/email", "/api/health"]) {
      const res = await middleware(spoofedRequest(path));
      expect(forwardedNames(res), path).not.toBeNull();
      expect(forwardedNames(res), path).not.toContain("x-tenant-id");
    }
    expect(getSession).not.toHaveBeenCalled();
    getSession.mockResolvedValue(null);
    // `/api/authz` and its kind were public while the prefixes had no trailing slash.
    for (const path of ["/api/ingestx", "/api/authz", "/api/healthz", "/api/health/x", "/login/x", "/api/v1/ingest", "/api/v1/ingestx", "/console"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("keeps the admin release route behind the session check", async () => {
    // Only the two agent download paths are public (issue #30); `/api/release`
    // itself publishes releases and needs a session.
    getSession.mockResolvedValue(null);
    for (const path of ["/api/release", "/api/release/manifest/extra", "/api/release/key-rotation/extra"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("does not treat a look-alike of the cron prefix as a cron route", async () => {
    // Only `/api/cron/<job>` is public; a sibling that merely starts the same
    // way is an ordinary session-protected route.
    getSession.mockResolvedValue(null);
    for (const path of ["/api/cron", "/api/cronjobs", "/api/crontab/x"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("keeps the admin content routes behind the session check", async () => {
    // Only the agent download paths are public (issue #30); halt, release and
    // rollback are operator actions and need a session.
    getSession.mockResolvedValue(null);
    for (const path of [
      "/api/content/halt",
      "/api/content/release",
      "/api/content/rollback",
      "/api/content/manifest",
      "/api/content/manifest/canary_0/extra",
    ]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("serves the two agent snapshot paths without a session and nothing else under /api/snapshot", async () => {
    // Regression (#76 lab run): the snapshot endpoints were not on the public list, so behind
    // nginx an agent got a 307 to /login and no snapshot was ever delivered. The handlers were
    // tested directly and never met the middleware.
    getSession.mockResolvedValue(null);
    for (const path of ["/api/snapshot/manifest", "/api/snapshot/artifact"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toBeNull();
    }
    for (const path of ["/api/snapshot", "/api/snapshot/other", "/api/snapshot/manifest/extra", "/api/snapshots/manifest"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("serves the two agent ML calibration paths without a session and nothing else under /api/ml", async () => {
    getSession.mockResolvedValue(null);
    for (const path of ["/api/ml/scores", "/api/ml/threshold"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toBeNull();
    }
    for (const path of ["/api/ml", "/api/ml/other", "/api/ml/scores/extra", "/api/ml/threshold/extra"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("serves the agent corpus submit path without a session and keeps the admin corpus routes behind it", async () => {
    // The submit handler authenticates the agent itself (proxy secret + client certificate);
    // finalize and versions are admin routes and need a session.
    getSession.mockResolvedValue(null);
    const submit = await middleware(spoofedRequest("/api/corpus/submit"));
    expect(submit.headers.get("location")).toBeNull();
    for (const path of ["/api/corpus/finalize", "/api/corpus/versions", "/api/corpus/submit/extra", "/api/corpus"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("serves the two agent enrol paths without a session and nothing else under /api/v1/enroll", async () => {
    // Regression (lab enrol round-trip): the enrol and renew routes landed in #137 with their
    // nginx locations but were not on the public list, so behind nginx an agent got a 307 to
    // /login and could never bootstrap. The handlers were tested directly and never met the
    // middleware. The admin mint route /api/enrollment/tokens must stay behind the session check.
    getSession.mockResolvedValue(null);
    for (const path of ["/api/v1/enroll", "/api/v1/enroll/renew"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toBeNull();
    }
    for (const path of ["/api/v1/enrollx", "/api/v1/enroll/extra", "/api/enrollment/tokens"]) {
      const res = await middleware(spoofedRequest(path));
      expect(res.headers.get("location"), path).toContain("/login");
    }
  });

  it("injects the session identity on protected routes", async () => {
    getSession.mockResolvedValue({
      session: { activeOrganizationId: "own-tenant" },
      user: { id: "u1" },
    });
    const res = await middleware(spoofedRequest("/api/cases"));
    expect(forwarded(res, "x-tenant-id")).toBe("own-tenant");
    expect(forwarded(res, "x-user-id")).toBe("u1");
  });

  it("forwards no tenant for a session without an active organization", async () => {
    getSession.mockResolvedValue({
      session: { activeOrganizationId: null },
      user: { id: "u1" },
    });
    const res = await middleware(spoofedRequest("/api/cases"));
    const names = forwardedNames(res);
    expect(names).not.toBeNull();
    expect(names).not.toContain("x-tenant-id");
    expect(forwarded(res, "x-user-id")).toBe("u1");
  });

  it("runs on every API route, public ones included", () => {
    // The old matcher excluded ingest/auth/health, so the public branch never
    // ran for them and nothing stripped their headers.
    expect(config.matcher).toContain("/api/:path*");
  });
});
