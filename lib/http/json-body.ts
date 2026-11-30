import { NextResponse } from "next/server";

/** The request's parsed JSON body, or the 400 to answer because it is not JSON. */
export type JsonBodyRead = { body: unknown } | { response: NextResponse };

/**
 * Reads the request body as JSON. A body that does not parse is the caller's fault and will
 * never succeed as sent, so it is answered `400 { error }`, not the 500 an uncaught
 * `SyntaxError` from `req.json()` becomes (SV-005). An agent does not retry a 4xx, which is
 * right here: resending the same bytes cannot help (docs/agent-protocol.md, "Status codes and
 * retries").
 */
export async function readJsonBody(req: Request): Promise<JsonBodyRead> {
  try {
    return { body: await req.json() };
  } catch {
    return { response: NextResponse.json({ error: "Request body is not valid JSON" }, { status: 400 }) };
  }
}
