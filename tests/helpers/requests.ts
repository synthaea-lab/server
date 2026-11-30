import { NextRequest } from "next/server";
import { createMtlsHeaders, createTenantHeaders } from "./http";

/**
 * The `NextRequest` an integration test hands a route handler, built the way the three kinds of
 * caller reach the server: an agent through the proxy, a signed-in console session, and the
 * scheduler. Each route handler reads only its own headers, so a test names the caller, not the
 * headers. A body is JSON-encoded; extra headers override the defaults (to drop one for a refusal
 * test, pass it empty).
 */
export type TestRequestInit = { method?: string; body?: unknown; headers?: Record<string, string> };

function build(path: string, headers: Record<string, string>, init: TestRequestInit): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: init.method,
    headers: { ...headers, ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

/**
 * A request as an agent makes it through the proxy: the mTLS headers nginx sets from the client
 * certificate, and the `X-Proxy-Secret` agent routes require. The secret is read from
 * `NGINX_PROXY_SECRET`, which an agent-route test sets to the value it checks against.
 */
export function agentRequest(path: string, enrollmentId: string, init: TestRequestInit = {}): NextRequest {
  return build(path, { ...createMtlsHeaders(enrollmentId), "X-Proxy-Secret": process.env.NGINX_PROXY_SECRET ?? "" }, init);
}

/** A request from a signed-in console session: the `x-tenant-id`/`x-user-id` headers the middleware sets. */
export function sessionRequest(path: string, tenantId: string, init: TestRequestInit & { userId?: string } = {}): NextRequest {
  return build(path, createTenantHeaders(tenantId, init.userId), init);
}

/** A request from the scheduler: the `CRON_SECRET` bearer the cron routes require. */
export function cronRequest(path: string, init: TestRequestInit = {}): NextRequest {
  return build(path, { Authorization: `Bearer ${process.env.CRON_SECRET}` }, init);
}
