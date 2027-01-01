import { describe, expect, it, vi, afterEach } from "vitest";
import {
  fixedWindowStart,
  hitRateLimit,
  retryAfterSeconds,
  sweepStaleRateLimits,
  maybeSweepRateLimits,
  type RateLimitDb,
  type RateLimitResultSet,
} from "@/lib/ratelimit";


/** Fake DB whose execute either echoes a scripted count or throws. */
function fakeDb(opts?: {
  count?: number;
  throwOnExecute?: boolean;
  calls?: Array<{ sql: string; args?: unknown[] }>;
}): RateLimitDb {
  return {
    async execute(stmt) {
      opts?.calls?.push(stmt);
      if (opts?.throwOnExecute) {
        throw new Error("db down");
      }
      const result: RateLimitResultSet = {
        rows: [{ count: opts?.count ?? 1 }],
        rowsAffected: 1,
      };
      return result;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fixed-window math", () => {
  it("windows are honest across the hour boundary", () => {
    // 10:59:59.900 local epoch-based math, windowSeconds 3600
    const beforeBoundary = Date.UTC(2027, 0, 1, 10, 59, 59, 900);
    const afterBoundary = Date.UTC(2027, 0, 1, 11, 0, 0, 0);
    expect(fixedWindowStart(beforeBoundary, 3600)).toBe(
      Date.UTC(2027, 0, 1, 10, 0, 0, 0) / 1000,
    );
    expect(fixedWindowStart(afterBoundary, 3600)).toBe(
      Date.UTC(2027, 0, 1, 11, 0, 0, 0) / 1000,
    );
    // 10-minute windows
    expect(fixedWindowStart(Date.UTC(2027, 0, 1, 10, 9, 59), 600)).toBe(
      Date.UTC(2027, 0, 1, 10, 0, 0) / 1000,
    );
    expect(fixedWindowStart(Date.UTC(2027, 0, 1, 10, 10, 0), 600)).toBe(
      Date.UTC(2027, 0, 1, 10, 10, 0) / 1000,
    );
  });

  it("windowEnd − now gives the caller an honest Retry-After", () => {
    const now = Date.UTC(2027, 0, 1, 10, 5, 0);
    const result = {
      kind: "limited" as const,
      count: 6,
      limit: 5,
      windowStart: Date.UTC(2027, 0, 1, 10, 0, 0) / 1000,
      windowEnd: Date.UTC(2027, 0, 1, 10, 10, 0) / 1000,
    };
    expect(retryAfterSeconds(result, now)).toBe(300);
    // never zero/negative — clamped to ≥1
    expect(retryAfterSeconds(result, Date.UTC(2027, 0, 1, 10, 9, 59, 500))).toBe(1);
  });
});

describe("hitRateLimit verdicts", () => {
  it("allowed while count ≤ limit, limited above", async () => {
    const db = fakeDb({ count: 5 });
    const res = await hitRateLimit({
      db,
      bucketKey: "login:ip:1.2.3.4",
      limit: 5,
      windowSeconds: 600,
      now: Date.UTC(2027, 0, 1, 9, 0, 0),
    });
    expect(res.kind).toBe("allowed");
    expect(res.count).toBe(5);
    expect(res.windowEnd - res.windowStart).toBe(600);

    const db2 = fakeDb({ count: 6 });
    const res2 = await hitRateLimit({
      db: db2,
      bucketKey: "login:ip:1.2.3.4",
      limit: 5,
      windowSeconds: 600,
    });
    expect(res2.kind).toBe("limited");
  });

  it("DB failure → db_error (fail-closed), zero count, honest window fields", async () => {
    const db = fakeDb({ throwOnExecute: true });
    const res = await hitRateLimit({
      db,
      bucketKey: "monitors:ip:1.1.1.1",
      limit: 10,
      windowSeconds: 3600,
      now: Date.UTC(2027, 0, 1, 12, 30, 0),
    });
    expect(res.kind).toBe("db_error");
    expect(res.count).toBe(0);
    expect(res.windowStart).toBe(Date.UTC(2027, 0, 1, 12, 0, 0) / 1000);
    expect(res.windowEnd).toBe(Date.UTC(2027, 0, 1, 13, 0, 0) / 1000);
  });

  it("never throws on DB failure", async () => {
    const db = fakeDb({ throwOnExecute: true });
    await expect(
      hitRateLimit({ db, bucketKey: "x", limit: 1, windowSeconds: 60 }),
    ).resolves.toHaveProperty("kind", "db_error");
  });

  it("upsert carries the bucket key and window start as args", async () => {
    const calls: Array<{ sql: string; args?: unknown[] }> = [];
    const db = fakeDb({ count: 1, calls });
    await hitRateLimit({
      db,
      bucketKey: "run:monitor:abc",
      limit: 6,
      windowSeconds: 3600,
      now: Date.UTC(2027, 0, 1, 0, 0, 0),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("ON CONFLICT");
    expect(calls[0]?.sql).toContain("RETURNING count");
    expect(calls[0]?.args).toEqual(["run:monitor:abc", Date.UTC(2027, 0, 1, 0, 0, 0) / 1000]);
  });
});

describe("stale sweep", () => {
  it("sweepStaleRateLimits deletes rows older than maxAge", async () => {
    const calls: Array<{ sql: string; args?: unknown[] }> = [];
    const db = fakeDb({ count: 0, calls });
    const removed = await sweepStaleRateLimits(db, Date.UTC(2027, 0, 2, 0, 0, 0), 86400);
    expect(removed).toBe(1);
    expect(calls[0]?.sql).toContain("DELETE FROM rate_limit_hits");
    expect(calls[0]?.args).toEqual([Date.UTC(2027, 0, 1, 0, 0, 0) / 1000]);
  });

  it("maybeSweepRateLimits runs on ~1% probability (injectable)", async () => {
    const db = fakeDb({ count: 0 });
    const skip = await maybeSweepRateLimits(db, Date.now(), () => 0.5);
    expect(skip).toBe(0);
    const run = await maybeSweepRateLimits(db, Date.now(), () => 0.001);
    expect(run).toBe(1);
  });
});
