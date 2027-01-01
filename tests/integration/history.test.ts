import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDb, afterAllCleanup, seedUsers, TEST_SESSION_SECRET } from "../helpers/db";
import type { Db } from "@/db/index";
import { insertDiff, insertMonitor, insertRun, type Monitor, type User } from "@/db/queries";
import { newId } from "@/db/uuid";
import { signSession } from "@/lib/session";
import { GET as historyGET } from "@/app/api/monitors/[id]/history/route";

// History API (BUILD_PLAN T25, ARCH §11, SEC-04 — IDOR MATRIX PART 2): stable
// shape, ASC order, owner scoping (foreign id ≡ unknown id, byte-identical
// 404), last-50 cap, rate limit 60/h per session fail-closed.

const ORIGIN = "http://localhost:3000";

let db: Db;
let userA: User;
let monitorA: Monitor;

function cookieFor(uid: string): string {
  const { value } = signSession(uid, { secret: TEST_SESSION_SECRET });
  return `st_session=${value}`;
}

function requestAs(uid: string): Request {
  return new Request(`${ORIGIN}/api/monitors/x/history`, {
    headers: { cookie: cookieFor(uid) },
  });
}

const ctxFor = (id: string) => ({ params: Promise.resolve({ id }) });

async function seedRun(
  monitorId: string,
  startedAt: Date,
  opts: { status?: "ok" | "failed" | "timeout"; ratio?: number | null; httpStatus?: number | null; alerted?: boolean } = {},
): Promise<string> {
  const runId = newId();
  const status = opts.status ?? "ok";
  await insertRun(db, {
    id: runId,
    monitorId,
    status,
    screenshotKey: status === "ok" ? `shots/${monitorId}/${runId}.png` : null,
    httpStatus: opts.httpStatus ?? (status === "ok" ? 200 : null),
    startedAt,
    durationMs: 900,
  });
  if (status === "ok" && opts.ratio !== undefined) {
    await insertDiff(db, {
      runId,
      baselineRunId: runId,
      baselineScreenshotKey: `shots/${monitorId}/${runId}.png`,
      diffPixelRatio: opts.ratio,
      diffImageKey: null,
      visionStatus: "skipped",
      alertedAt: opts.alerted === true ? startedAt : null,
      alertChannel: opts.alerted === true ? "email" : null,
    });
  }
  return runId;
}

beforeAll(async () => {
  db = (await getTestDb()).db;
  const users = await seedUsers(db);
  userA = users.userA;
  monitorA = await insertMonitor(db, userA.id, {
    name: "History Monitor",
    url: "https://history.test/",
    viewportW: 1280,
    viewportH: 720,
    scheduleCron: "0 3 * * *",
    thresholdPct: 2,
  });
});

afterAll(() => afterAllCleanup());

describe("GET /api/monitors/[id]/history — shape + ordering", () => {
  it("returns the stable §11 shape for an owned monitor, ASC by time", async () => {
    const t0 = new Date("2027-03-01T03:00:00.000Z");
    const run1 = await seedRun(monitorA.id, t0, { ratio: 0, alerted: true });
    const run2 = await seedRun(monitorA.id, new Date(t0.getTime() + 3600_000), { ratio: 3.2 });
    await seedRun(monitorA.id, new Date(t0.getTime() + 7200_000), { status: "failed" });

    const res = await historyGET(requestAs(userA.id), ctxFor(monitorA.id));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      history: Array<{ runId: string; startedAt: string; diffRatio: number | null; thresholdPct: number; runStatus: string }>;
    };
    expect(body.history).toHaveLength(3);
    for (const point of body.history) {
      expect(Object.keys(point).sort()).toEqual([
        "diffRatio",
        "runId",
        "runStatus",
        "startedAt",
        "thresholdPct",
      ]);
    }
    expect(body.history.map((p) => p.runId)).toEqual([run1, run2, body.history[2]!.runId]);
    expect(body.history[0]).toEqual({
      runId: run1,
      startedAt: "2027-03-01T03:00:00.000Z",
      diffRatio: 0,
      thresholdPct: 2,
      runStatus: "ok",
    });
    expect(body.history[1]!.diffRatio).toBe(3.2);
    expect(body.history[2]!.runStatus).toBe("failed");
    expect(body.history[2]!.diffRatio).toBeNull();
  });

  it("caps at the last 50 runs, still ASC (newest kept)", async () => {
    // dedicated monitor → exactly 55 runs, arithmetic stays obvious
    const capMonitor = await insertMonitor(db, userA.id, {
      name: "History Cap Monitor",
      url: "https://history-cap.test/",
      viewportW: 1280,
      viewportH: 720,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    const base = Date.UTC(2027, 2, 1, 0, 0, 0);
    for (let i = 0; i < 55; i += 1) {
      await seedRun(capMonitor.id, new Date(base + i * 1000), { status: i % 5 === 4 ? "failed" : "ok", ratio: i % 5 === 4 ? undefined : i * 0.1 });
    }
    const res = await historyGET(requestAs(userA.id), ctxFor(capMonitor.id));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { history: Array<{ runId: string; startedAt: string }> };
    expect(body.history).toHaveLength(50);
    // ASC: first point is the 6th run seeded (00:05), last is the 55th (00:54)
    expect(body.history[0]!.startedAt).toBe("2027-03-01T00:00:05.000Z");
    expect(body.history[49]!.startedAt).toBe("2027-03-01T00:00:54.000Z");
    const times = body.history.map((p) => p.startedAt);
    expect([...times].sort()).toEqual(times); // ascending
  });
});

describe("IDOR matrix part 2 (SEC-04)", () => {
  it("foreign monitor history → 404 byte-identical to unknown-id; zero leak", async () => {
    const { userB } = await seedUsers(db);
    const unknownId = "00000000-0000-4000-8000-000000000000";
    const foreign = await historyGET(requestAs(userB.id), ctxFor(monitorA.id));
    const unknown = await historyGET(requestAs(userB.id), ctxFor(unknownId));
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
  });

  it("non-uuid id → uniform 404; missing session → 401", async () => {
    const bad = await historyGET(
      requestAs(userA.id),
      ctxFor("../../etc/passwd"),
    );
    expect(bad.status).toBe(404);
    const noSession = await historyGET(
      new Request(`${ORIGIN}/api/monitors/${monitorA.id}/history`),
      ctxFor(monitorA.id),
    );
    expect(noSession.status).toBe(401);
  });
});

describe("rate limit 60/h per session (fail-closed)", () => {
  it("the 61st hit → 429 with Retry-After", async () => {
    // dedicated synthetic uid → fresh bucket (routes scope by the signed uid)
    const uid = newId();
    let last: Response | null = null;
    for (let i = 0; i < 61; i += 1) {
      last = await historyGET(requestAs(uid), ctxFor(monitorA.id));
    }
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBeDefined();
    const body = (await last!.json()) as { error: { code: string } };
    expect(body.error.code).toBe("rate_limited");
  });
});
