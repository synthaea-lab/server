import { afterEach, describe, expect, it, vi } from "vitest";
import { callApi, UNREACHABLE_MESSAGE } from "@/lib/client/api-call";
import { SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";

/** A `fetch` that answers once with a Response-like object. */
function fetchReturning(response: Partial<Response> & { jsonBody?: unknown; jsonThrows?: boolean }) {
  return vi.fn().mockResolvedValue({
    ok: response.ok ?? true,
    status: response.status ?? 200,
    redirected: response.redirected ?? false,
    url: response.url ?? "http://localhost/api/thing",
    json: response.jsonThrows ? () => Promise.reject(new Error("not json")) : () => Promise.resolve(response.jsonBody ?? {}),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("callApi", () => {
  it("returns the server's ok, status and parsed body when it answers", async () => {
    vi.stubGlobal("fetch", fetchReturning({ ok: true, status: 201, jsonBody: { hunt: { id: "h1" } } }));

    const outcome = await callApi<{ hunt: { id: string } }>("/api/hunts", { method: "POST", body: { name: "x" } });

    expect(outcome).toEqual({ kind: "answered", ok: true, status: 201, body: { hunt: { id: "h1" } } });
  });

  it("sends a JSON content type and body only when there is a body", async () => {
    const fetchMock = fetchReturning({});
    vi.stubGlobal("fetch", fetchMock);

    await callApi("/api/hunts/h1", { method: "DELETE" });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });

  it("reports an answer the browser could not reach as no-answer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const outcome = await callApi("/api/hunts/h1/run", { method: "POST" });

    expect(outcome).toEqual({ kind: "no-answer", message: UNREACHABLE_MESSAGE });
  });

  it("reads a redirect to the sign-in page as the session having ended", async () => {
    vi.stubGlobal("fetch", fetchReturning({ redirected: true, url: "http://localhost/login" }));

    const outcome = await callApi("/api/hunts/h1/run", { method: "POST" });

    expect(outcome).toEqual({ kind: "no-answer", message: SESSION_ENDED_MESSAGE });
  });

  it("parses a non-JSON body as an empty record", async () => {
    vi.stubGlobal("fetch", fetchReturning({ ok: false, status: 502, jsonThrows: true }));

    const outcome = await callApi("/api/hunts/h1/run", { method: "POST" });

    expect(outcome).toEqual({ kind: "answered", ok: false, status: 502, body: {} });
  });
});
