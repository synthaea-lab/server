import { MAX_DELAY_MS, nextDelayMs } from "./backoff";
import type { SendResult } from "./send";

/**
 * What one send attempt means for its row (#863), decided from the receiver's answer alone:
 *
 * - `delivered`: a 2xx;
 * - `paused`: a 410, the receiver says it is gone; the channel pauses at once and the row waits;
 * - `retry`: a retryable answer with a step of the backoff schedule left, `delayMs` from now;
 * - `failed`: a final answer, or a retryable one past the last step.
 */
export type DeliveryOutcome =
  | { kind: "delivered" }
  | { kind: "paused" }
  | { kind: "retry"; delayMs: number }
  | { kind: "failed" };

/** "Gone": the receiver will never take the channel's notifications again. */
const HTTP_GONE = 410;

/** Answers a receiver sends when it is slow or busy, not wrong: the attempt is worth repeating. */
const RETRYABLE_STATUSES = new Set([408, 425, 429]);
const FIRST_SERVER_ERROR_STATUS = 500;
/** Answers whose `Retry-After` is honoured: rate limited, unavailable. */
const RETRY_AFTER_STATUSES = new Set([429, 503]);
const MS_PER_SECOND = 1000;

/** `attempts` is the number made so far, this one included. */
export function classifyOutcome(result: SendResult, attempts: number): DeliveryOutcome {
  if (result.ok) return { kind: "delivered" };
  if (result.statusCode === HTTP_GONE) return { kind: "paused" };
  if (!isRetryable(result)) return { kind: "failed" };
  const scheduledMs = nextDelayMs(attempts);
  if (scheduledMs === null) return { kind: "failed" };
  return { kind: "retry", delayMs: retryDelayMs(result, scheduledMs) };
}

/** A network error (no status: timeout, TLS, blocked) is retried, and so are the busy answers. */
function isRetryable(result: SendResult): boolean {
  const status = result.statusCode;
  if (status === undefined) return true;
  return RETRYABLE_STATUSES.has(status) || status >= FIRST_SERVER_ERROR_STATUS;
}

/** The receiver's `Retry-After` is honoured, never shorter than the schedule, capped at the largest step. */
function retryDelayMs(result: SendResult, scheduledMs: number): number {
  const honoursRetryAfter = result.statusCode !== undefined && RETRY_AFTER_STATUSES.has(result.statusCode);
  if (!honoursRetryAfter || result.retryAfterSeconds === undefined) return scheduledMs;
  return Math.min(Math.max(scheduledMs, result.retryAfterSeconds * MS_PER_SECOND), MAX_DELAY_MS);
}
