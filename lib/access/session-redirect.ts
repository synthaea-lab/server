/**
 * A `fetch` answered by a redirect to the sign-in page means the session ended: the browser
 * followed it silently and handed back the login page with a 200, which is not the JSON the
 * action expected (a caller that only reads `res.ok` takes it for success). Every console action
 * says so with `SESSION_ENDED_MESSAGE`, instead of a failure the user cannot act on.
 */
export function isSignInRedirect(res: { redirected: boolean; url: string }): boolean {
  if (!res.redirected) return false;
  try {
    return new URL(res.url, "http://localhost").pathname.replace(/\/+$/, "") === "/login";
  } catch {
    return false;
  }
}

/** What an action shows when its session ended; what was typed stays on the page for the retry. */
export const SESSION_ENDED_MESSAGE = "Your session has ended. Sign in again, then retry.";
