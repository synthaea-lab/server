/**
 * What the sign-in page says when the server refuses a sign-in. Pure, and safe in a client
 * bundle. Only wrong credentials say so: a refused origin once read as "That email and password
 * do not match", so an operator who opened the console by another address of the host (a LAN
 * or VPN one not in AUTH_TRUSTED_ORIGINS) kept retyping a password that was right.
 */

export const WRONG_CREDENTIALS_MESSAGE = "That email and password do not match an account.";

const KNOWN_REFUSALS: Readonly<Record<string, string>> = {
  INVALID_EMAIL_OR_PASSWORD: WRONG_CREDENTIALS_MESSAGE,
  INVALID_ORIGIN:
    "This server does not accept sign-ins from this address. Open the console by the address it was set up for, or ask the operator to add this one to AUTH_TRUSTED_ORIGINS.",
};

/** The sentence for a refused sign-in, from the answer's status and better-auth's `{ code, message }` body. */
export function signInRefusalMessage(status: number, body: unknown): string {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const code = typeof record.code === "string" ? record.code : "";
  if (Object.hasOwn(KNOWN_REFUSALS, code)) return KNOWN_REFUSALS[code];
  if (status === 401) return WRONG_CREDENTIALS_MESSAGE;
  const detail = typeof record.message === "string" && record.message ? `: ${record.message}` : "";
  return `The server refused the sign-in (status ${status})${detail}.`;
}
