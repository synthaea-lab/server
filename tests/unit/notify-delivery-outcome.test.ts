import { describe, expect, it } from "vitest";
import { BACKOFF_MS, MAX_DELAY_MS } from "@/lib/notify/backoff";
import { classifyOutcome } from "@/lib/notify/delivery-outcome";

const FIRST_ATTEMPT = 1;
const LAST_SCHEDULED_ATTEMPT = BACKOFF_MS.length;

describe("classifyOutcome", () => {
  it("calls a 2xx delivered", () => {
    expect(classifyOutcome({ ok: true, statusCode: 204 }, FIRST_ATTEMPT)).toEqual({ kind: "delivered" });
  });

  it("calls a 2xx delivered even past the last scheduled attempt", () => {
    expect(classifyOutcome({ ok: true, statusCode: 200 }, LAST_SCHEDULED_ATTEMPT + 1)).toEqual({ kind: "delivered" });
  });

  it("pauses on a 410, whatever the attempt count", () => {
    expect(classifyOutcome({ ok: false, statusCode: 410 }, FIRST_ATTEMPT)).toEqual({ kind: "paused" });
    expect(classifyOutcome({ ok: false, statusCode: 410 }, LAST_SCHEDULED_ATTEMPT + 1)).toEqual({ kind: "paused" });
  });

  it("retries a network error on the schedule", () => {
    expect(classifyOutcome({ ok: false, errorClass: "timeout" }, FIRST_ATTEMPT))
      .toEqual({ kind: "retry", delayMs: BACKOFF_MS[0] });
    expect(classifyOutcome({ ok: false, errorClass: "blocked" }, LAST_SCHEDULED_ATTEMPT))
      .toEqual({ kind: "retry", delayMs: BACKOFF_MS[LAST_SCHEDULED_ATTEMPT - 1] });
  });

  it.each([408, 425, 429, 500, 502, 503, 504])("retries a %i on the schedule", (statusCode) => {
    expect(classifyOutcome({ ok: false, statusCode }, 2)).toEqual({ kind: "retry", delayMs: BACKOFF_MS[1] });
  });

  it.each([400, 401, 403, 404, 422])("fails a %i at once", (statusCode) => {
    expect(classifyOutcome({ ok: false, statusCode }, FIRST_ATTEMPT)).toEqual({ kind: "failed" });
  });

  it("fails a retryable answer past the last scheduled attempt", () => {
    expect(classifyOutcome({ ok: false, statusCode: 503 }, LAST_SCHEDULED_ATTEMPT + 1)).toEqual({ kind: "failed" });
    expect(classifyOutcome({ ok: false }, LAST_SCHEDULED_ATTEMPT + 1)).toEqual({ kind: "failed" });
  });

  it.each([429, 503])("honours the Retry-After of a %i when it is longer than the schedule", (statusCode) => {
    expect(classifyOutcome({ ok: false, statusCode, retryAfterSeconds: 600 }, FIRST_ATTEMPT))
      .toEqual({ kind: "retry", delayMs: 600_000 });
  });

  it("never waits less than the schedule for a shorter Retry-After", () => {
    expect(classifyOutcome({ ok: false, statusCode: 429, retryAfterSeconds: 1 }, FIRST_ATTEMPT))
      .toEqual({ kind: "retry", delayMs: BACKOFF_MS[0] });
  });

  it("caps a Retry-After at the largest step", () => {
    expect(classifyOutcome({ ok: false, statusCode: 503, retryAfterSeconds: 7 * 24 * 3600 }, FIRST_ATTEMPT))
      .toEqual({ kind: "retry", delayMs: MAX_DELAY_MS });
  });

  it("ignores a Retry-After on a retryable status that is not rate limiting or unavailability", () => {
    expect(classifyOutcome({ ok: false, statusCode: 500, retryAfterSeconds: 600 }, FIRST_ATTEMPT))
      .toEqual({ kind: "retry", delayMs: BACKOFF_MS[0] });
  });
});
