import { NextRequest, NextResponse } from "next/server";
import { lookupSession } from "@/lib/access/session-lookup";
import { buildIdentityHeaders, stripIdentityHeaders } from "@/lib/access/tenant";

/**
 * Public routes - no authentication required, and no identity either: the client's own identity
 * headers are dropped on them too, not just on protected routes. Each entry is one way a path
 * matches; the comment says why the route has no browser session.
 */
// Each prefix ends with `/`: a bare `/api/auth` also matched `/api/authz`, so a future session
// route with such a name would have skipped the login check.
const PUBLIC_PATH_PREFIXES = [
  "/api/ingest/",
  // The agent's versioned ingest paths (`transport::DEFAULT_INGEST_ENDPOINT`,
  // `DEFAULT_HEARTBEAT_ENDPOINT`); same model as /api/ingest.
  "/api/v1/ingest/",
  "/api/auth/",
  // Scheduled jobs: the caller is a scheduler with no browser session. Each
  // handler authenticates itself with `verifyCronRequest` (CRON_SECRET, fails
  // closed when unset); without this the middleware redirected every cron call
  // to /login before the handler ran.
  "/api/cron/",
] as const;

const PUBLIC_EXACT_PATHS: ReadonlySet<string> = new Set([
  // Agent release download (issue #30): authenticated by nginx proxy secret
  // + mTLS in the handlers, like ingest, not by a browser session. Exact
  // paths, so the session-protected admin route `/api/release` stays behind
  // the session check.
  "/api/release/manifest",
  "/api/release/artifact",
  // The key rotation an agent applies: same model, same exact-path rule.
  "/api/release/key-rotation",
  // Agent content download (issue #30): same model as the release routes.
  // The admin routes under /api/content (halt, release, rollback) are not
  // listed and stay behind the session check.
  "/api/content/artifact",
  // Agent common-set snapshot download: the agent's mTLS identity is the
  // credential, checked by the handlers (`authenticateAgent`); no browser session exists.
  "/api/snapshot/manifest",
  "/api/snapshot/artifact",
  // Agent per-site ML threshold calibration: mTLS-authenticated by the handlers
  // (`authenticateAgent`); no browser session exists.
  "/api/ml/scores",
  "/api/ml/threshold",
  // Agent corpus submission: the agent's mTLS identity is the credential, checked by the
  // handler (`authenticateAgent`). Exact path: finalize and versions are admin routes and
  // stay behind the session check.
  "/api/corpus/submit",
  // Agent bootstrap enrolment: the host has no browser session and no client certificate yet.
  // The handler authenticates it with the nginx proxy secret and a one-time enrollment token
  // (`verifyProxyAuth` + `consumeEnrollmentToken`). Exact path, so the admin mint route
  // `/api/enrollment/tokens` stays behind the session check. Renewal is reached the same way,
  // its handler authenticating the agent's presented certificate (`authenticateAgent`).
  "/api/v1/enroll",
  "/api/v1/enroll/renew",
  "/api/health",
  "/login",
  "/",
]);

const PUBLIC_PATH_PATTERNS = [
  // Agent content manifest, one segment per ring (same model as `/api/content/artifact`).
  /^\/api\/content\/manifest\/[^/]+$/,
] as const;

function isPublicPath(pathname: string): boolean {
  return (
    PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ||
    PUBLIC_EXACT_PATHS.has(pathname) ||
    PUBLIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

export async function middleware(req: NextRequest) {
  if (isPublicPath(req.nextUrl.pathname)) {
    return NextResponse.next({
      request: { headers: stripIdentityHeaders(req.headers) },
    });
  }

  // Not `auth.api.getSession`: this runs on the Edge runtime, where the database adapter
  // cannot (#810).
  const session = await lookupSession(req.headers);
  if (!session) {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // Inject tenant context for protected routes
  const headers = buildIdentityHeaders(req.headers, {
    tenantId: session.session.activeOrganizationId,
    userId: session.user.id,
  });

  return NextResponse.next({
    request: { headers },
  });
}

// Every API route runs the middleware, public ones included. The old matcher
// excluded ingest/auth/health, so the public branch above never ran for them
// and their handlers received client identity headers untouched.
export const config = {
  matcher: ["/console/:path*", "/api/:path*"],
};
