import type { InValue } from "@libsql/client";

// Fail-closed fixed-window rate limiter (portfolioforge pattern, ARCH §13).
// Counters live in rate_limit_hits (composite PK bucket_key + window_start =
// the atomic upsert key). ANY database failure yields kind: "db_error" —
// callers MUST map that to 503 (fail-closed), never fail-open.
//
// Retry-After is computed BY THE CALLER from windowEnd − now (T05 ruling).

export type RateLimitKind = "allowed" | "limited" | "db_error";

export interface RateLimitResult {
  kind: RateLimitKind;
  /** Hits recorded in the current window (0 on db_error). */
  count: number;
  limit: number;
  /** Unix seconds of the fixed-window start (floor(now / window)). */
  windowStart: number;
  /** Unix seconds of the window end — caller derives Retry-After from this. */
  windowEnd: number;
}

/** Minimal client surface needed (structural — fakes and the real client both satisfy it). */
export interface RateLimitDb {
  execute(stmt: { sql: string; args?: InValue[] }): Promise<RateLimitResultSet>;
}

export interface RateLimitResultSet {
  rows: ArrayLike<Record<string, unknown>>;
  rowsAffected?: number;
}

/** Start (unix seconds) of the fixed window containing nowMs. */
export function fixedWindowStart(nowMs: number, windowSeconds: number): number {
  return Math.floor(nowMs / 1000 / windowSeconds) * windowSeconds;
}

/**
 * Record one hit against `bucketKey` and return the verdict.
 * Atomic via INSERT … ON CONFLICT DO UPDATE … RETURNING.
 */
export async function hitRateLimit(opts: {
  db: RateLimitDb;
  bucketKey: string;
  limit: number;
  windowSeconds: number;
  /** injectable clock (ms) — tests assert window-boundary honesty */
  now?: number;
}): Promise<RateLimitResult> {
  const nowMs = opts.now ?? Date.now();
  const windowStart = fixedWindowStart(nowMs, opts.windowSeconds);
  const windowEnd = windowStart + opts.windowSeconds;
  try {
    const res = await opts.db.execute({
      sql: `INSERT INTO rate_limit_hits (bucket_key, window_start, count)
            VALUES (?, ?, 1)
            ON CONFLICT (bucket_key, window_start)
            DO UPDATE SET count = count + 1
            RETURNING count`,
      args: [opts.bucketKey, windowStart],
    });
    const first = res.rows[0];
    const count = first === undefined ? 1 : Number(first["count"]);
    return {
      kind: count > opts.limit ? "limited" : "allowed",
      count,
      limit: opts.limit,
      windowStart,
      windowEnd,
    };
  } catch {
    return {
      kind: "db_error",
      count: 0,
      limit: opts.limit,
      windowStart,
      windowEnd,
    };
  }
}

/** Seconds the caller should put in a Retry-After header for a 429. */
export function retryAfterSeconds(result: RateLimitResult, nowMs = Date.now()): number {
  return Math.max(1, Math.ceil(result.windowEnd * 1000 - nowMs) / 1000);
}

/** DELETE rows whose window ended more than maxAgeSeconds ago. Returns rows removed. */
export async function sweepStaleRateLimits(
  db: RateLimitDb,
  nowMs = Date.now(),
  maxAgeSeconds = 86400,
): Promise<number> {
  const cutoff = Math.floor(nowMs / 1000) - maxAgeSeconds;
  const res = await db.execute({
    sql: "DELETE FROM rate_limit_hits WHERE window_start < ?",
    args: [cutoff],
  });
  return Number(res.rowsAffected ?? 0) || 0;
}

const SWEEP_PROBABILITY = 0.01; // 1% of cron invocations sweep (ARCH §13)

/** 1%-probability stale sweep for the cron path; `random` injectable. */
export async function maybeSweepRateLimits(
  db: RateLimitDb,
  nowMs = Date.now(),
  random: () => number = Math.random,
): Promise<number> {
  if (random() < SWEEP_PROBABILITY) {
    return sweepStaleRateLimits(db, nowMs);
  }
  return 0;
}
