import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/index";
import { runs } from "@/db/schema";
import { monitors as monitorsTable } from "@/db/schema";
import type { Monitor } from "@/db/queries";
import { GET as cronGET } from "@/app/api/cron/run/route";
import { runCronPipeline } from "@/lib/cron/pipeline";
import { LibsqlStorageDriver } from "@/lib/storage/libsql-driver";
import type { Storage } from "@/lib/storage";
import { newId } from "@/db/uuid";
import {
  afterAllCleanup,
  getTestDb,
  seedUsers,
} from "../helpers/db";
import {
  createFakeLauncher,
  fakePngBytes,
  type FakeLauncherController,
} from "../helpers/fake-launcher";
import type { FetchLike, SsrfResolver } from "@/lib/ssrf";

// Cron end-to-end (TEST_PLAN §4.7) — FakeLauncher + real tmp DB, network-free
// (the redirect probe is a synthetic fetch). Covers bearer matrix, due-set
// selection with oldest-first ordering, the ≤10 cap + deferral, wall-budget
// stop, failure isolation, the recovery-pass skip for daily monitors, and
// last_run_at advancement to the matched fire instant.

const NOW = new Date("2027-03-01T15:00:05.000Z");

const syntheticProbe: FetchLike = async () =>
  new Response("<html><body>probe</body></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });

const syntheticDns: SsrfResolver = async () => [
  { address: "93.184.216.34", family: 4 },
];

let db: Db;
let storage: Storage;
let operatorId: string;
let controller: FakeLauncherController;

interface SeedOverrides {
  url?: string;
  scheduleCron?: string;
  status?: "active" | "paused";
  lastRunAt?: Date | null;
  createdAt?: Date;
}

async function seedMonitor(overrides: SeedOverrides = {}): Promise<Monitor> {
  const inserted = await db
    .insert(monitorsTable)
    .values({
      id: newId(),
      userId: operatorId,
      name: `Monitor ${overrides.url ?? "https://a.test"}`,
      url: overrides.url ?? "https://a.test/",
      viewportW: 1280,
      viewportH: 720,
      scheduleCron: overrides.scheduleCron ?? "0 3 * * *",
      thresholdPct: 2,
      status: overrides.status ?? "active",
      lastRunAt: overrides.lastRunAt ?? null,
      createdAt: overrides.createdAt ?? new Date("2027-01-01T00:00:00.000Z"),
      updatedAt: new Date("2027-01-01T00:00:00.000Z"),
    })
    .returning();
  return inserted[0]!;
}

function makeOptions(extra: Parameters<typeof runCronPipeline>[0] = {}) {
  return {
    launcher: controller.launcher,
    storage,
    now: NOW,
    resolve: syntheticDns,
    fetchImpl: syntheticProbe,
    ...extra,
  };
}

async function runsForMonitor(monitorId: string) {
  return db.select().from(runs).where(eq(runs.monitorId, monitorId));
}

/**
 * Clean slate per pipeline test: the file DB accumulates monitors from
 * earlier tests (including ones left deferred by cap/wall-budget cases).
 * Advancing EVERY monitor's last_run_at to NOW makes them all not-due,
 * so each test asserts against exactly the monitors it seeds.
 */
async function settleAllMonitors(): Promise<void> {
  await db.update(monitorsTable).set({ lastRunAt: NOW });
}

beforeAll(async () => {
  db = (await getTestDb()).db;
  const { userA } = await seedUsers(db);
  operatorId = userA.id;
  storage = new LibsqlStorageDriver(db);
});

afterAll(() => afterAllCleanup());

describe("cron /api/cron/run — bearer gate (SEC-12)", () => {
  it("missing / wrong / wrong-scheme bearer → uniform 401 (timing-safe compare is structural: digest + timingSafeEqual, length-guarded)", async () => {
    const attempts: Array<Record<string, string> | undefined> = [
      undefined,
      { authorization: "" },
      { authorization: "Bearer wrong-secret" },
      { authorization: "Basic dev-cron-secret" },
      { authorization: "Bearer " },
    ];
    for (const headers of attempts) {
      const res = await cronGET(
        new Request("http://localhost:3000/api/cron/run", { headers }),
      );
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("unauthorized");
    }
  });

  it("correct dev-default bearer → 200 with an empty-run summary (no due monitors, no browser launched)", async () => {
    const res = await cronGET(new Request("http://localhost:3000/api/cron/run", {
      headers: { authorization: "Bearer dev-cron-secret" },
    }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ran: number; deferred: number; skipped: { paused: number; notDue: number }; failures: unknown[] };
    expect(body).toEqual({ ran: 0, skipped: { paused: 0, notDue: 0 }, deferred: 0, failures: [] });
  });
});

describe("cron pipeline — due selection, ordering, budgets", () => {
  it("runs due monitors oldest-first; paused/not-due skipped; last_run_at advances to the fire instant", async () => {
    controller = createFakeLauncher([{}, {}, {}]);
    await settleAllMonitors();
    const m1 = await seedMonitor({
      url: "https://one.test/",
      scheduleCron: "0 3 * * *",
      lastRunAt: new Date("2027-03-01T02:30:00.000Z"), // due (fire 03:00)
    });
    const m5 = await seedMonitor({
      url: "https://five.test/",
      scheduleCron: "0 */2 * * *",
      lastRunAt: null, // never run; createdAt 2027-01-01 → due
    });
    const m2 = await seedMonitor({
      url: "https://two.test/",
      scheduleCron: "0 15 * * *",
      lastRunAt: new Date("2027-03-01T14:30:00.000Z"), // due (fire 15:00 ≤ now)
    });
    await seedMonitor({ url: "https://paused.test/", status: "paused" });
    await seedMonitor({
      url: "https://notdue.test/",
      scheduleCron: "0 3 * * *",
      lastRunAt: new Date("2027-03-01T03:00:05.000Z"), // already ran the 03:00 fire
    });

    const summary = await runCronPipeline(makeOptions());
    expect(summary).toEqual({
      ran: 3,
      skipped: { paused: 1, notDue: 1 },
      deferred: 0,
      failures: [],
    });

    // oldest-first execution order: m5 (createdAt Jan 1) → m1 (02:30) → m2 (14:30)
    const gotoUrls = controller.contexts.map((c) => c.pages[0]!.gotoCalls[0]!.url);
    expect(gotoUrls).toEqual(["https://five.test/", "https://one.test/", "https://two.test/"]);

    // browser pinned to the due hosts and closed afterwards
    expect(controller.launchCalls[0]!.hostResolverRules).toBe(
      "MAP * ~NOTFOUND , EXCLUDE five.test , EXCLUDE one.test , EXCLUDE two.test",
    );
    expect(controller.browserClosed).toBe(true);

    // runs rows ok + screenshots stored under shots/{monitorId}/{runId}.png
    for (const monitor of [m1, m5, m2]) {
      const rows = await runsForMonitor(monitor.id);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.status).toBe("ok");
      expect(row.screenshotKey).toBe(`shots/${monitor.id}/${row.id}.png`);
      const stored = await storage.get(row.screenshotKey!);
      expect(stored?.bytes).toEqual(fakePngBytes());
    }

    // last_run_at advanced to the matched FIRE instant (recovery math)
    const reloaded1 = await db.select().from(monitorsTable).where(eq(monitorsTable.id, m1.id));
    expect(reloaded1[0]!.lastRunAt!.toISOString()).toBe("2027-03-01T03:00:00.000Z");
    const reloaded2 = await db.select().from(monitorsTable).where(eq(monitorsTable.id, m2.id));
    expect(reloaded2[0]!.lastRunAt!.toISOString()).toBe("2027-03-01T15:00:00.000Z");
    const reloaded5 = await db.select().from(monitorsTable).where(eq(monitorsTable.id, m5.id));
    expect(reloaded5[0]!.lastRunAt!.toISOString()).toBe("2027-03-01T14:00:00.000Z");
  });

  it("11th due monitor is deferred (CRON_MAX_MONITORS cap)", async () => {
    controller = createFakeLauncher(Array.from({ length: 11 }, () => ({})));
    await settleAllMonitors();
    const created: Monitor[] = [];
    for (let i = 0; i < 11; i += 1) {
      created.push(
        await seedMonitor({
          url: `https://cap-${i}.test/`,
          scheduleCron: "0 * * * *",
          lastRunAt: new Date(Date.UTC(2027, 2, 1, 1, i, 0, 0)), // staggered → deterministic order
        }),
      );
    }
    const summary = await runCronPipeline(makeOptions({ maxMonitors: 10 }));
    expect(summary.ran).toBe(10);
    expect(summary.deferred).toBe(1);
    expect(summary.failures).toEqual([]);
    // the newest (last-seeded ordering key) is the deferred one
    const deferredId = created[10]!.id;
    expect(await runsForMonitor(deferredId)).toHaveLength(0);
    expect(await runsForMonitor(created[0]!.id)).toHaveLength(1);
  });

  it("wall-budget stop mid-loop reports deferred (never truncates mid-monitor)", async () => {
    controller = createFakeLauncher([
      { settleMs: 100 },
      { settleMs: 100 },
      { settleMs: 100 },
    ]);
    await settleAllMonitors();
    // all three due: fires 03:00.. in (lastRunAt, NOW]
    await seedMonitor({ url: "https://wb-1.test/", lastRunAt: new Date("2027-03-01T01:00:00Z") });
    await seedMonitor({ url: "https://wb-2.test/", lastRunAt: new Date("2027-03-01T02:00:00Z") });
    await seedMonitor({ url: "https://wb-3.test/", lastRunAt: new Date("2027-03-01T02:30:00Z") });

    const summary = await runCronPipeline(makeOptions({ wallBudgetS: 0.05 }));
    expect(summary.ran).toBe(1);
    expect(summary.deferred).toBe(2);
    expect(summary.failures).toEqual([]);
    expect(controller.contexts).toHaveLength(1); // second monitor never started
  });

  it("monitor failure recorded + loop continues + last_run_at still advances", async () => {
    controller = createFakeLauncher([
      { gotoError: "net::ERR_NAME_NOT_RESOLVED" },
      {},
    ]);
    await settleAllMonitors();
    const bad = await seedMonitor({ url: "https://broken.test/", lastRunAt: new Date("2027-03-01T01:00:00Z") });
    const good = await seedMonitor({ url: "https://works.test/", lastRunAt: new Date("2027-03-01T02:00:00Z") });

    const summary = await runCronPipeline(makeOptions());
    expect(summary.ran).toBe(1);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]!.monitorId).toBe(bad.id);
    expect(summary.failures[0]!.reason).toContain("ERR_NAME_NOT_RESOLVED");

    const badRuns = await runsForMonitor(bad.id);
    expect(badRuns[0]!.status).toBe("failed");
    expect(badRuns[0]!.screenshotKey).toBeNull();
    expect(badRuns[0]!.errorMessage).toContain("ERR_NAME_NOT_RESOLVED");
    const goodRuns = await runsForMonitor(good.id);
    expect(goodRuns[0]!.status).toBe("ok");

    // last_run_at advanced even for the failure (prevents immediate re-fire)
    const reloadedBad = await db.select().from(monitorsTable).where(eq(monitorsTable.id, bad.id));
    expect(reloadedBad[0]!.lastRunAt!.toISOString()).toBe("2027-03-01T03:00:00.000Z");
  });

  it("storage put failure → run failed 'storage write failed', loop continues (both monitors attempt)", async () => {
    controller = createFakeLauncher([{}, {}]);
    await settleAllMonitors();
    const failingStorage: Storage = {
      id: "libsql",
      put: async () => {
        throw new Error("disk full");
      },
      get: async () => null,
      delete: async () => undefined,
    };
    const bad = await seedMonitor({ url: "https://putfail.test/", lastRunAt: new Date("2027-03-01T01:00:00Z") });
    const other = await seedMonitor({ url: "https://putok.test/", lastRunAt: new Date("2027-03-01T02:00:00Z") });

    const summary = await runCronPipeline(makeOptions({ storage: failingStorage }));
    expect(summary.ran).toBe(0);
    expect(summary.failures).toHaveLength(2);
    expect(summary.failures[0]!.monitorId).toBe(bad.id);
    expect(summary.failures[0]!.reason).toBe("storage write failed");
    const badRuns = await runsForMonitor(bad.id);
    expect(badRuns[0]!.status).toBe("failed");
    expect(badRuns[0]!.errorMessage).toBe("storage write failed");
    const otherRuns = await runsForMonitor(other.id);
    expect(otherRuns[0]!.status).toBe("failed");
  });

  it("corrupt cron row (out-of-grammar) is skipped as notDue — never crashes the loop", async () => {
    controller = createFakeLauncher([]);
    await settleAllMonitors();
    await seedMonitor({ url: "https://corrupt.test/", scheduleCron: "totally bogus" });
    const summary = await runCronPipeline(makeOptions());
    // the shared file DB keeps earlier tests' rows (one paused, rest notDue);
    // the corrupt monitor must be among the skipped and nothing may run
    expect(summary.ran).toBe(0);
    expect(summary.deferred).toBe(0);
    expect(summary.failures).toEqual([]);
    expect(summary.skipped.notDue).toBeGreaterThanOrEqual(1);
    expect(controller.contexts).toHaveLength(0);
  });

  it("watchdog timeout inside the pipeline → run row status timeout, loop continues", async () => {
    controller = createFakeLauncher([
      { gotoHangsUntilClose: true },
      {},
    ]);
    await settleAllMonitors();
    const slow = await seedMonitor({ url: "https://slow.test/", lastRunAt: new Date("2027-03-01T01:00:00Z") });
    const fine = await seedMonitor({ url: "https://fine.test/", lastRunAt: new Date("2027-03-01T02:00:00Z") });
    const summary = await runCronPipeline(makeOptions({ perMonitorTimeoutMs: 100 }));
    expect(summary.ran).toBe(1);
    expect(summary.failures).toHaveLength(1);
    const slowRuns = await runsForMonitor(slow.id);
    expect(slowRuns[0]!.status).toBe("timeout");
    expect(slowRuns[0]!.errorMessage).toContain("watchdog");
    expect((await runsForMonitor(fine.id))[0]!.status).toBe("ok");
    expect(controller.contexts[0]!.closed).toBe(true);
  });
});
