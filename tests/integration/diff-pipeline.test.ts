import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDb, afterAllCleanup, seedUsers } from "../helpers/db";
import type { Db } from "@/db/index";
import { diffs, monitors as monitorsTable, runs } from "@/db/schema";
import { insertMonitor, insertRun, type Monitor, type Run, type User } from "@/db/queries";
import { newId } from "@/db/uuid";
import { decodePngSafe, probePngDimensions } from "@/lib/imaging/png";
import { parseRegionReport } from "@/schemas/regions";
import { runDiffPipeline } from "@/lib/diff/pipeline";
import { runCronPipeline } from "@/lib/cron/pipeline";
import { LibsqlStorageDriver } from "@/lib/storage/libsql-driver";
import type { Storage } from "@/lib/storage";
import type { VisionProvider } from "@/lib/vision/types";
import type { FetchLike, SsrfResolver } from "@/lib/ssrf";
import { BLUE, WHITE, blockPng, solidPng } from "../fixtures/png/synth";
import { fakePngBytes } from "../helpers/fake-launcher";

// Diff pipeline integration (TEST_PLAN §4.6, BUILD_PLAN T21): first-run
// baseline semantics, pinned baseline, pinned-not-found fallback, undecodable
// baseline, threshold boundary (equal never alerts), vision outcomes, and the
// cron wiring (run row → diff row) with FakeLauncher + real imaging.

const NOW = new Date("2027-03-01T03:00:05.000Z");

const syntheticProbe: FetchLike = async () =>
  new Response("<html><body>probe</body></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });

const syntheticDns: SsrfResolver = async () => [{ address: "93.184.216.34", family: 4 }];

let db: Db;
let storage: Storage;
let operator: User;

async function seedMonitor(overrides: Partial<{ thresholdPct: number }> = {}): Promise<Monitor> {
  return insertMonitor(db, operator.id, {
    name: "Diff Target",
    url: "https://diff-target.test/",
    viewportW: 1280,
    viewportH: 720,
    scheduleCron: "0 3 * * *",
    thresholdPct: overrides.thresholdPct ?? 2,
  });
}

/** Insert an ok run row + store its screenshot bytes (the cron invariant). */
async function seedOkRun(
  monitor: Monitor,
  pngBytes: Uint8Array,
  startedAt: Date,
): Promise<Run> {
  const runId = newId();
  const screenshotKey = `shots/${monitor.id}/${runId}.png`;
  await storage.put(screenshotKey, pngBytes, "image/png");
  return insertRun(db, {
    id: runId,
    monitorId: monitor.id,
    status: "ok",
    screenshotKey,
    httpStatus: 200,
    startedAt,
    finishedAt: new Date(startedAt.getTime() + 1000),
    durationMs: 1000,
  });
}

async function reloadMonitor(monitorId: string): Promise<Monitor> {
  const rows = await db.select().from(monitorsTable).where(eq(monitorsTable.id, monitorId));
  return rows[0]!;
}

async function diffsForRun(runId: string) {
  return db.select().from(diffs).where(eq(diffs.runId, runId));
}

const throwingProvider: VisionProvider = {
  id: "openai",
  isConfigured: () => true,
  describeDiff: async () => {
    throw new Error("provider exploded");
  },
};

beforeAll(async () => {
  db = (await getTestDb()).db;
  storage = new LibsqlStorageDriver(db);
  operator = (await seedUsers(db)).userA;
});

afterAll(() => afterAllCleanup());

describe("first run → baseline semantics", () => {
  it("no prior run → this run becomes the baseline: ratio null, no overlay, vision skipped, never alerts", async () => {
    const monitor = await seedMonitor();
    const run = await seedOkRun(monitor, solidPng(640, 400, WHITE), NOW);

    const result = await runDiffPipeline({ db, storage, monitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.ratio).toBeNull();
    expect(result.alertable).toBe(false);
    expect(result.visionStatus).toBe("skipped");

    expect(result.diff.baselineRunId).toBe(run.id);
    expect(result.diff.baselineScreenshotKey).toBe(run.screenshotKey);
    expect(result.diff.diffPixelRatio).toBeNull();
    expect(result.diff.diffImageKey).toBeNull();
    expect(result.diff.visionStatus).toBe("skipped");
    expect(result.diff.visionProvider).toBeNull();
    expect(result.diff.visionMd).toBeNull();
    expect(result.diff.regionReportJson).toBeNull();
    expect(await diffsForRun(run.id)).toHaveLength(1);
  });
});

describe("full diff against a baseline", () => {
  it("computes ratio, stores the overlay, records the region report + pixel-only vision", async () => {
    const monitor = await seedMonitor();
    const baseline = await seedOkRun(monitor, solidPng(640, 400, WHITE), NOW);
    const run = await seedOkRun(
      monitor,
      blockPng(640, 400, { x: 448, y: 64, w: 128, h: 64 }, BLUE),
      new Date(NOW.getTime() + 60_000),
    );

    const result = await runDiffPipeline({ db, storage, monitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.diff.baselineRunId).toBe(baseline.id);
    expect(result.diff.baselineScreenshotKey).toBe(baseline.screenshotKey);
    expect(result.ratio).toBeGreaterThan(0);
    expect(result.alertable).toBe(true); // 3.2% > threshold 2%
    expect(result.visionStatus).toBe("pixel_only"); // no keys in this environment

    // overlay stored under diffs/{diffId}.png with the normalized canvas dims
    expect(result.diff.diffImageKey).toBe(`diffs/${result.diff.id}.png`);
    const overlay = await storage.get(result.diff.diffImageKey!);
    expect(overlay).not.toBeNull();
    expect(probePngDimensions(overlay!.bytes)).toEqual({ width: 640, height: 400 });
    expect(decodePngSafe(overlay!.bytes)).not.toBeNull();

    // region report parses against the DATA_MODEL §3 contract
    const report = parseRegionReport(result.diff.regionReportJson);
    expect(report).not.toBeNull();
    expect(report!.canvas).toEqual({ width: 640, height: 400 });
    expect(report!.clusters.length).toBeGreaterThan(0);
    expect(report!.clusters[0]!.positionHint).toBe("top-right");

    // pixel-only vision text recorded as PLAIN TEXT
    expect(result.diff.visionProvider).toBe("pixel-only");
    expect(result.diff.visionMd).toContain("region at top-right");
    expect(result.diff.visionMd).not.toMatch(/<[^>]+>/);
  });

  it("vision provider failure never fails the run (D5) — vision_status error with pixel-only text", async () => {
    const monitor = await seedMonitor();
    await seedOkRun(monitor, solidPng(640, 400, WHITE), NOW);
    const run = await seedOkRun(
      monitor,
      blockPng(640, 400, { x: 448, y: 64, w: 128, h: 64 }, BLUE),
      new Date(NOW.getTime() + 60_000),
    );
    const result = await runDiffPipeline({ db, storage, monitor, run, providers: [throwingProvider] });
    if (!result.ok) throw new Error(result.reason);
    expect(result.ok).toBe(true);
    expect(result.ratio).toBeGreaterThan(0);
    expect(result.visionStatus).toBe("error");
    expect(result.diff.visionProvider).toBe("pixel-only");
    expect(result.diff.visionMd!.length).toBeGreaterThan(0);
  });
});

describe("baseline policy", () => {
  it("pinned baseline is honored even when a newer ok run exists", async () => {
    const monitor = await seedMonitor();
    const pinned = await seedOkRun(monitor, solidPng(300, 200, WHITE), NOW);
    const newer = await seedOkRun(
      monitor,
      solidPng(300, 200, WHITE),
      new Date(NOW.getTime() + 60_000),
    );
    await db
      .update(monitorsTable)
      .set({ baselineRunId: pinned.id })
      .where(eq(monitorsTable.id, monitor.id));
    const pinnedMonitor = await reloadMonitor(monitor.id);

    const run = await seedOkRun(
      pinnedMonitor,
      blockPng(300, 200, { x: 96, y: 64, w: 64, h: 64 }, BLUE),
      new Date(NOW.getTime() + 120_000),
    );
    const result = await runDiffPipeline({ db, storage, monitor: pinnedMonitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.diff.baselineRunId).toBe(pinned.id);
    expect(result.diff.baselineScreenshotKey).toBe(pinned.screenshotKey);
    expect(result.ratio).toBeGreaterThan(0);
    // ratio compares against the PINNED (300×200) canvas, not the newer run
    const report = parseRegionReport(result.diff.regionReportJson);
    expect(report!.canvas).toEqual({ width: 300, height: 200 });
    expect(newer.id).not.toBe(pinned.id); // sanity
  });

  it("pinned id that does not exist falls back to the newest ok run", async () => {
    const monitor = await seedMonitor();
    await seedOkRun(monitor, solidPng(200, 150, WHITE), NOW);
    const newest = await seedOkRun(
      monitor,
      solidPng(200, 150, WHITE),
      new Date(NOW.getTime() + 60_000),
    );
    await db
      .update(monitorsTable)
      .set({ baselineRunId: newId() }) // deleted/foreign run — not found
      .where(eq(monitorsTable.id, monitor.id));
    const brokenMonitor = await reloadMonitor(monitor.id);

    const run = await seedOkRun(
      brokenMonitor,
      blockPng(200, 150, { x: 64, y: 32, w: 32, h: 32 }, BLUE),
      new Date(NOW.getTime() + 120_000),
    );
    const result = await runDiffPipeline({ db, storage, monitor: brokenMonitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.diff.baselineRunId).toBe(newest.id);
    expect(result.ratio).toBeGreaterThan(0);
  });

  it("undecodable baseline bytes → ratio null + vision skipped (run row stays ok)", async () => {
    const monitor = await seedMonitor();
    const garbage = await seedOkRun(monitor, fakePngBytes(128), NOW); // PNG-shaped, undecodable
    const run = await seedOkRun(
      monitor,
      blockPng(200, 150, { x: 64, y: 32, w: 32, h: 32 }, BLUE),
      new Date(NOW.getTime() + 60_000),
    );
    const result = await runDiffPipeline({ db, storage, monitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.ratio).toBeNull();
    expect(result.alertable).toBe(false);
    expect(result.visionStatus).toBe("skipped");
    expect(result.diff.baselineRunId).toBe(garbage.id);
    expect(result.diff.diffImageKey).toBeNull();
    expect(result.diff.visionMd).toBeNull();
    expect(result.diff.regionReportJson).toBeNull();
  });

  it("baseline bytes missing from storage → same null-ratio path", async () => {
    const monitor = await seedMonitor();
    // run row exists but the bytes were never stored (storage loss)
    await insertRun(db, {
      id: newId(),
      monitorId: monitor.id,
      status: "ok",
      screenshotKey: `shots/${monitor.id}/${newId()}.png`,
      httpStatus: 200,
      startedAt: NOW,
    });
    const run = await seedOkRun(
      monitor,
      blockPng(200, 150, { x: 64, y: 32, w: 32, h: 32 }, BLUE),
      new Date(NOW.getTime() + 60_000),
    );
    const result = await runDiffPipeline({ db, storage, monitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.ratio).toBeNull();
    expect(result.visionStatus).toBe("skipped");
  });

  it("a run is never its own baseline (auto pick excludes the current run)", async () => {
    const monitor = await seedMonitor();
    const baseline = await seedOkRun(monitor, solidPng(200, 150, WHITE), NOW);
    const run = await seedOkRun(
      monitor,
      solidPng(200, 150, WHITE), // identical to baseline
      new Date(NOW.getTime() + 60_000),
    );
    const result = await runDiffPipeline({ db, storage, monitor, run });
    if (!result.ok) throw new Error(result.reason);
    expect(result.diff.baselineRunId).toBe(baseline.id);
    expect(result.ratio).toBe(0);
    expect(result.alertable).toBe(false);
  });
});

describe("threshold semantics through the pipeline (strictly greater)", () => {
  it("ratio exactly equal to the threshold does NOT alert; above it does", async () => {
    const monitor = await seedMonitor({ thresholdPct: 2 });
    const baseline = await seedOkRun(monitor, solidPng(20, 20, WHITE), NOW);

    // 8 px of 400 = exactly 2.0% → equal never alerts
    const equalRun = await seedOkRun(
      monitor,
      blockPng(20, 20, { x: 0, y: 0, w: 2, h: 4 }, BLUE),
      new Date(NOW.getTime() + 60_000),
    );
    const equal = await runDiffPipeline({ db, storage, monitor, run: equalRun });
    if (!equal.ok) throw new Error(equal.reason);
    expect(equal.ratio).toBe(2);
    expect(equal.alertable).toBe(false);
    expect(equal.diff.baselineRunId).toBe(baseline.id);

    // 10 px of 400 = 2.5% > 2 → alertable (pinned so the baseline stays put)
    const aboveRun = await seedOkRun(
      monitor,
      blockPng(20, 20, { x: 0, y: 0, w: 2, h: 5 }, BLUE),
      new Date(NOW.getTime() + 120_000),
    );
    await db
      .update(monitorsTable)
      .set({ baselineRunId: baseline.id })
      .where(eq(monitorsTable.id, monitor.id));
    const pinnedMonitor = await reloadMonitor(monitor.id);
    const above = await runDiffPipeline({ db, storage, monitor: pinnedMonitor, run: aboveRun });
    if (!above.ok) throw new Error(above.reason);
    expect(above.ratio).toBe(2.5);
    expect(above.alertable).toBe(true);
  });
});

describe("failure containment", () => {
  it("storage read failure → ok:false reason (never throws into the cron loop)", async () => {
    const monitor = await seedMonitor();
    await seedOkRun(monitor, solidPng(100, 100, WHITE), NOW);
    const run = await seedOkRun(
      monitor,
      blockPng(100, 100, { x: 10, y: 10, w: 20, h: 20 }, BLUE),
      new Date(NOW.getTime() + 60_000),
    );
    const failingStorage: Storage = {
      id: "libsql",
      put: async () => undefined,
      get: async () => {
        throw new Error("disk error");
      },
      delete: async () => undefined,
    };
    const result = await runDiffPipeline({ db, storage: failingStorage, monitor, run });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("disk error");
    }
  });

  it("non-ok run or foreign monitor/run pair is rejected up front", async () => {
    const monitor = await seedMonitor();
    const failedRun = await insertRun(db, {
      id: newId(),
      monitorId: monitor.id,
      status: "failed",
      errorMessage: "capture failed",
      startedAt: NOW,
    });
    const result = await runDiffPipeline({ db, storage, monitor, run: failedRun });
    expect(result.ok).toBe(false);
  });
});

describe("cron wiring (T21): ok run → diff row", () => {
  it("first cron run writes the baseline diff; the next due run writes a real diff", async () => {
    // settle every monitor seeded by earlier tests so ONLY the target is due
    await db.update(monitorsTable).set({ lastRunAt: NOW });
    const controller = (await import("../helpers/fake-launcher")).createFakeLauncher([
      { screenshotBytes: solidPng(400, 300, WHITE) },
      { screenshotBytes: blockPng(400, 300, { x: 128, y: 64, w: 128, h: 64 }, BLUE) },
    ]);
    // */12 fires at 03:00 (first pass) and 12:00 (due again by the 15:00 pass)
    const monitor = await insertMonitor(db, operator.id, {
      name: "Cron Diff",
      url: "https://cron-diff.test/",
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 */12 * * *",
      thresholdPct: 2,
    });

    // first invocation (03:00 pass): run → baseline semantics
    const first = await runCronPipeline({
      launcher: controller.launcher,
      storage,
      now: NOW,
      resolve: syntheticDns,
      fetchImpl: syntheticProbe,
    });
    expect(first.ran).toBe(1);
    expect(first.failures).toEqual([]);
    const firstRows = await diffsForMonitor(monitor.id);
    expect(firstRows).toHaveLength(1);
    expect(firstRows[0]!.diffPixelRatio).toBeNull();
    expect(firstRows[0]!.visionStatus).toBe("skipped");

    // second invocation (15:00 recovery pass): run → real diff vs the first
    const second = await runCronPipeline({
      launcher: controller.launcher,
      storage,
      now: new Date("2027-03-01T15:00:05.000Z"),
      resolve: syntheticDns,
      fetchImpl: syntheticProbe,
    });
    expect(second.ran).toBe(1);
    expect(second.failures).toEqual([]);
    const rows = await diffsForMonitor(monitor.id);
    expect(rows).toHaveLength(2);
    const baselineRow = rows.find((d) => d.diffPixelRatio === null)!;
    const realDiff = rows.find((d) => d.diffPixelRatio !== null)!;
    expect(realDiff.runId).not.toBe(baselineRow.runId);
    expect(realDiff.baselineRunId).toBe(baselineRow.runId);
    expect(realDiff.baselineScreenshotKey).toBe(baselineRow.baselineScreenshotKey);
    expect(realDiff.diffPixelRatio!).toBeGreaterThan(0);
    expect(realDiff.diffImageKey).toBe(`diffs/${realDiff.id}.png`);
    expect(realDiff.visionStatus).toBe("pixel_only");
    expect(realDiff.visionProvider).toBe("pixel-only");
    const overlay = await storage.get(realDiff.diffImageKey!);
    expect(probePngDimensions(overlay!.bytes)).toEqual({ width: 400, height: 300 });
  });
});

/** Diff rows for one monitor (diffs have no monitor_id — join through runs). */
async function diffsForMonitor(monitorId: string) {
  const rows = await db
    .select({ diff: diffs })
    .from(diffs)
    .innerJoin(runs, eq(diffs.runId, runs.id))
    .where(eq(runs.monitorId, monitorId));
  return rows.map((r) => r.diff);
}
