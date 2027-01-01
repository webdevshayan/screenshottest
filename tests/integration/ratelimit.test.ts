import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@libsql/client";
import {
  hitRateLimit,
  sweepStaleRateLimits,
  fixedWindowStart,
} from "@/lib/ratelimit";
import { afterAllCleanup, getTestDb } from "../helpers/db";

describe("ratelimit — real DB windows", () => {
  let client: Client;
  beforeAll(async () => {
    client = (await getTestDb()).client;
  });
  afterAll(() => afterAllCleanup());

  it("increments honestly: 5 allowed, 6th limited within one window", async () => {
    const bucket = "login:ip:10.1.1.1";
    const now = Date.UTC(2027, 0, 1, 8, 0, 0);
    const verdicts = [];
    for (let i = 0; i < 6; i += 1) {
      verdicts.push(
        (
          await hitRateLimit({
            db: client,
            bucketKey: bucket,
            limit: 5,
            windowSeconds: 600,
            now,
          })
        ).kind,
      );
    }
    expect(verdicts).toEqual([
      "allowed",
      "allowed",
      "allowed",
      "allowed",
      "allowed",
      "limited",
    ]);
  });

  it("windows reset across the boundary — honest at the hour edge", async () => {
    const bucket = "monitors:ip:10.1.1.2";
    const w1 = Date.UTC(2027, 0, 1, 11, 59, 59, 999);
    const w2 = Date.UTC(2027, 0, 1, 12, 0, 0, 0);
    const r1 = await hitRateLimit({
      db: client,
      bucketKey: bucket,
      limit: 1,
      windowSeconds: 3600,
      now: w1,
    });
    expect(r1.kind).toBe("allowed");
    const r2 = await hitRateLimit({
      db: client,
      bucketKey: bucket,
      limit: 1,
      windowSeconds: 3600,
      now: w1,
    });
    expect(r2.kind).toBe("limited");
    const r3 = await hitRateLimit({
      db: client,
      bucketKey: bucket,
      limit: 1,
      windowSeconds: 3600,
      now: w2,
    });
    expect(r3.kind).toBe("allowed");
    expect(r3.windowStart).toBe(fixedWindowStart(w2, 3600));
    expect(r3.count).toBe(1);
  });

  it("buckets are independent", async () => {
    const now = Date.UTC(2027, 0, 1, 14, 0, 0);
    const a = await hitRateLimit({
      db: client,
      bucketKey: "shares:session:u1",
      limit: 1,
      windowSeconds: 3600,
      now,
    });
    const b = await hitRateLimit({
      db: client,
      bucketKey: "shares:session:u2",
      limit: 1,
      windowSeconds: 3600,
      now,
    });
    expect(a.kind).toBe("allowed");
    expect(b.kind).toBe("allowed");
  });

  it("sweep removes stale rows and keeps fresh ones", async () => {
    const freshStart = fixedWindowStart(Date.UTC(2027, 0, 1, 20, 0, 0), 3600);
    const staleStart = fixedWindowStart(Date.UTC(2026, 11, 30, 0, 0, 0), 3600);
    await client.execute({
      sql: "INSERT INTO rate_limit_hits (bucket_key, window_start, count) VALUES (?, ?, 3)",
      args: ["stale:bucket", staleStart],
    });
    await client.execute({
      sql: "INSERT INTO rate_limit_hits (bucket_key, window_start, count) VALUES (?, ?, 7)",
      args: ["fresh:bucket", freshStart],
    });

    const removed = await sweepStaleRateLimits(
      client,
      Date.UTC(2027, 0, 1, 20, 0, 0),
      86400,
    );
    expect(removed).toBeGreaterThanOrEqual(1);

    const fresh = await client.execute({
      sql: "SELECT count FROM rate_limit_hits WHERE bucket_key = ?",
      args: ["fresh:bucket"],
    });
    expect(Number(fresh.rows[0]?.["count"])).toBe(7);
    const stale = await client.execute({
      sql: "SELECT COUNT(*) AS c FROM rate_limit_hits WHERE bucket_key = ?",
      args: ["stale:bucket"],
    });
    expect(Number(stale.rows[0]?.["c"])).toBe(0);
  });
});
