import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";

/**
 * One call from a console action to a server route, with the three ways a browser `fetch` falls
 * short of a JSON answer handled once: the request never left (offline, DNS), the session ended so
 * the browser silently followed a redirect to `/login` (a 200 that is the login page, not the JSON
 * the action expected), and a body that is not JSON. Every console action went through the same
 * four lines by hand; now it reads the outcome.
 *
 * A caller that cannot reach the server and one whose session ended both only have a sentence to
 * show, so the two collapse into `no-answer` carrying that sentence; `answered` carries the server's
 * own `ok`, status and parsed body for the action to read. A non-JSON body parses to `{}`, which the
 * response readers treat as an empty record.
 */
export type ApiOutcome<T> =
  | { kind: "answered"; ok: boolean; status: number; body: T }
  | { kind: "no-answer"; message: string };

/** The sentence an action shows when its request never reached the server. */
export const UNREACHABLE_MESSAGE = "The request did not reach the server";

export async function callApi<T = unknown>(
  input: string,
  init: { method?: string; body?: unknown } = {}
): Promise<ApiOutcome<T>> {
  const hasBody = init.body !== undefined;
  let response: Response;
  try {
    response = await fetch(input, {
      method: init.method,
      headers: hasBody ? { "Content-Type": "application/json" } : undefined,
      body: hasBody ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return { kind: "no-answer", message: UNREACHABLE_MESSAGE };
  }
  if (isSignInRedirect(response)) return { kind: "no-answer", message: SESSION_ENDED_MESSAGE };
  const body = (await response.json().catch(() => ({}))) as T;
  return { kind: "answered", ok: response.ok, status: response.status, body };
}
