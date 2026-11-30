/**
 * The session behind a request's cookie, for `middleware.ts` (#810).
 *
 * The middleware runs in Next's Edge runtime, where the database client (`pg` needs Node's
 * sockets), and so better-auth's database adapter, cannot run; Prisma's client refused it the
 * same way (`PrismaClient is not configured to run in Edge Runtime`). It therefore asks the Node
 * route `/api/auth/get-session` over the loopback and reads the answer, instead of importing
 * `@/lib/auth`. Keep this module free of `@/lib/auth` and `@/lib/db`.
 *
 * Fails closed: a missing cookie, a refusal, a network error, a timeout or an answer of an
 * unexpected shape is "no session", which the middleware turns into a redirect to `/login`.
 */
import { listenPort } from "@/lib/env";


/** What the middleware needs from a session. */
export type LookedUpSession = {
  session: { activeOrganizationId: string | null };
  user: { id: string };
};

/** A hung auth route must not hang every console request. */
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * Where this server answers on its own loopback. Never derived from the request's `Host` or
 * `X-Forwarded-Host`: those are the client's, and the request carries the session cookie.
 */
function selfOrigin(): string {
  return `http://127.0.0.1:${listenPort(process.env)}`;
}

export async function lookupSession(headers: Headers): Promise<LookedUpSession | null> {
  const cookie = headers.get("cookie");
  if (!cookie) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(`${selfOrigin()}/api/auth/get-session`, {
      headers: { cookie },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return readSession(body);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readSession(body: unknown): LookedUpSession | null {
  if (!isObject(body)) return null;
  const { session, user } = body;
  if (!isObject(session) || !isObject(user)) return null;
  const id = nonEmptyString(user.id);
  if (id === null) return null;
  return {
    session: { activeOrganizationId: nonEmptyString(session.activeOrganizationId) },
    user: { id },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
