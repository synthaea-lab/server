import { NextResponse } from "next/server";
import type { z } from "zod";

/**
 * A query string validated against a schema: the parsed values, or the 400 to return. Mirrors the
 * `{ response }` shape the auth guards use, so a route reads `if ("response" in parsed)`. A query
 * parameter a route does not name is ignored (zod strips it); an invalid value a route does name is
 * refused here rather than reaching a query, where an unknown `status` would silently match nothing.
 */
export type ParsedQuery<T> = { query: T } | { response: NextResponse };

export function parseQuery<T>(searchParams: URLSearchParams, schema: z.ZodType<T>): ParsedQuery<T> {
  const result = schema.safeParse(Object.fromEntries(searchParams));
  if (!result.success) {
    return { response: NextResponse.json({ error: "Invalid query parameters", details: result.error.errors }, { status: 400 }) };
  }
  return { query: result.data };
}

/** The row-count bounds a list route accepts for its `limit` query parameter. */
export type LimitBounds = {
  /** The count used when `limit` is absent or not a whole number. */
  fallback: number;
  max: number;
  min?: number;
};

const WHOLE_NUMBER = /^-?\d+$/;
const DIGITS = /^\d+$/;

/**
 * A query parameter that must be a count from 1 up: digits only (no sign, point or exponent),
 * within the safe integers. `undefined` when it is absent or anything else.
 */
export function parsePositiveInteger(raw: string | null): number | undefined {
  if (raw === null || !DIGITS.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/**
 * The `limit` query parameter as a row count for `take`: `fallback` when it is absent or not a
 * whole number (so `?limit=abc` cannot reach a query as `NaN`), otherwise clamped to
 * `[min, max]` (so a negative count cannot flip the query's order).
 */
export function parseLimit(searchParams: URLSearchParams, { fallback, max, min = 1 }: LimitBounds): number {
  const raw = searchParams.get("limit");
  if (raw === null || !WHOLE_NUMBER.test(raw)) return fallback;
  return Math.min(Math.max(Number(raw), min), max);
}
