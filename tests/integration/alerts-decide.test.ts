import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDb, afterAllCleanup, seedUsers } from "../helpers/db";
import type { Db } from "@/db/index";
import { diffs, monitors as monitorsTable, runs, shares } from "@/db/schema";
import {
  insertDiff,
  insertMonitor,
  insertRun,
  type Diff,
  type Monitor,
  type User,
} from "@/db/queries";
import { newId } from "@/db/uuid";
import {
  decideAlert,
  newAlertInvocationState,
  ALERT_MAX_SENDS_PER_INVOCATION,
  type AlertChannels,
} from "@/lib/alerts/decide";
import type { AlertPayload } from "@/lib/alerts/payload";
import { runCronPipeline } from "@/lib/cron/pipeline";
import { LibsqlStorageDriver } from "@/lib/storage/libsql-driver";
import type { Storage } from "@/lib/storage";
import { createFakeLauncher } from "../helpers/fake-launcher";
import { BLUE, WHITE, blockPng, solidPng } from "../fixtures/png/synth";
import type { FetchLike, SsrfResolver } from "@/lib/ssrf";

// Alert decision integration (BUILD_PLAN T24, ARCH §9, D6): strict threshold,
// 6 h dedup (DB + in-memory attempt layers), ≤10 sends/invocation cap,
// per-channel fallback email→webhook, success-only stamping, and the cron
// pipeline wiring. Cron wiring tests settle ALL monitors first (advancing
// last_run_at past every window) so each assertion sees exactly the monitors
// it seeds — same isolation pattern as cron-run.test.ts.

const NOW = new Date("2027-03-01T09:00:00.000Z");

const syntheticProbe: FetchLike = async () =>
  new Response("<html><body>probe</body></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });

const syntheticDns: SsrfResolver = async () => [{ address: "93.184.216.34", family: 4 }];

let db: Db;
let storage: Storage;
let operator: User;
let monitorSeq = 0;

interface ChannelSpy {
  channels: AlertChannels;
  payloads: AlertPayload[];
  invoked: Array<"email" | "webhook">;
}

function sentSpy(): ChannelSpy {
  const spy: ChannelSpy = { channels: {} as AlertChannels, payloads: [], invoked: [] };
  spy.channels = {
    email: async (payload) => {
      spy.payloads.push(payload);
      spy.invoked.push("email");
      return { status: "sent" };
    },
    webhook: async (payload) => {
      spy.payloads.push(payload);
      spy.invoked.push("webhook");
      return { status: "sent" };
    },
  };
  return spy;
}

function failingEmailSpy(webhook: "sent" | "skipped"): ChannelSpy {
  const spy: ChannelSpy = { channels: {} as AlertChannels, payloads: [], invoked: [] };
  spy.channels = {
    email: async (payload) => {
      spy.payloads.push(payload);
      spy.invoked.push("email");
      return { status: "failed", reason: "email gateway responded HTTP 500" };
    },
    webhook: async (payload) => {
      spy.payloads.push(payload);
      // invoked[] records WIRE attempts only (sent/failed) — a skipped
      // channel was never attempted (that is the point being asserted)
      const result =
        webhook === "sent" ? { status: "sent" as const } : { status: "skipped" as const, reason: "missing-config" };
      if (result.status !== "skipped") {
        spy.invoked.push("webhook");
      }
      return result;
    },
  };
  return spy;
}

async function seedAlertablePair(
  overrides: Partial<{ thresholdPct: number }> = {},
): Promise<{ monitor: Monitor; diff: Diff }> {
  monitorSeq += 1;
  const monitor = await insertMonitor(db, operator.id, {
    name: `Alert Monitor ${monitorSeq}`,
    url: `https://alert-${monitorSeq}.test/`,
    viewportW: 400,
    viewportH: 300,
    scheduleCron: "0 3 * * *",
    thresholdPct: overrides.thresholdPct ?? 2,
  });
  const run = await insertRun(db, {
    id: newId(),
    monitorId: monitor.id,
    status: "ok",
    screenshotKey: `shots/${monitor.id}/${newId()}.png`,
    httpStatus: 200,
    startedAt: NOW,
  });
  const diff = await insertDiff(db, {
    runId: run.id,
    baselineRunId: run.id,
    baselineScreenshotKey: run.screenshotKey ?? "shots/x/y.png",
    diffPixelRatio: 3.2,
    diffImageKey: null,
    visionStatus: "pixel_only",
    visionProvider: "pixel-only",
    visionMd: "region at top-center (412x96): 8,102 changed px",
  });
  return { monitor, diff };
}

/** Seed an alerted diff (stamped) for a monitor at `alertedAt`. */
async function seedAlertedDiff(monitorId: string, alertedAt: Date, channel: "email" | "webhook"): Promise<void> {
  const run = await insertRun(db, {
    monitorId,
    status: "ok",
    screenshotKey: `shots/${monitorId}/${newId()}.png`,
    startedAt: new Date(alertedAt.getTime() - 60_000),
  });
  await insertDiff(db, {
    runId: run.id,
    baselineRunId: run.id,
    baselineScreenshotKey: run.screenshotKey ?? "shots/x/y.png",
    diffPixelRatio: 5,
    diffImageKey: null,
    visionStatus: "skipped",
    alertedAt,
    alertChannel: channel,
  });
}

async function reloadDiff(diffId: string): Promise<Diff> {
  const rows = await db.select().from(diffs).where(eq(diffs.id, diffId));
  return rows[0]!;
}

function makeDecideArgs(
  pair: { monitor: Monitor; diff: Diff },
  state = newAlertInvocationState(),
) {
  return {
    db,
    userId: operator.id,
    monitorId: pair.monitor.id,
    monitorName: pair.monitor.name,
    monitorUrl: pair.monitor.url,
    runId: pair.diff.runId,
    diffId: pair.diff.id,
    ratio: pair.diff.diffPixelRatio,
    thresholdPct: pair.monitor.thresholdPct,
    visionSummary: pair.diff.visionMd,
    state,
    now: NOW,
  };
}

beforeAll(async () => {
  db = (await getTestDb()).db;
  storage = new LibsqlStorageDriver(db);
  operator = (await seedUsers(db)).userA;
});

afterAll(() => afterAllCleanup());

describe("threshold gate (strictly greater)", () => {
  it("equal ratio never alerts (zero channel invocations)", async () => {
    const pair = await seedAlertablePair();
    const spy = sentSpy();
    const decision = await decideAlert({
      ...makeDecideArgs(pair),
      ratio: pair.monitor.thresholdPct,
      channels: spy.channels,
    });
    expect(decision).toEqual({ alerted: false, channel: null, reason: "not-above-threshold" });
    expect(spy.invoked).toHaveLength(0);
    const row = await reloadDiff(pair.diff.id);
    expect(row.alertedAt).toBeNull();
    expect(row.alertChannel).toBeNull();
  });

  it("below-threshold and null ratios never alert", async () => {
    const pair = await seedAlertablePair();
    const spy = sentSpy();
    expect(
      await decideAlert({ ...makeDecideArgs(pair), ratio: pair.monitor.thresholdPct - 0.1, channels: spy.channels }),
    ).toMatchObject({ alerted: false, reason: "not-above-threshold" });
    expect(
      await decideAlert({ ...makeDecideArgs(pair), ratio: null, channels: spy.channels }),
    ).toMatchObject({ alerted: false, reason: "not-above-threshold" });
    expect(spy.invoked).toHaveLength(0);
  });
});

describe("success path + stamping", () => {
  it("above threshold → email first; diff stamped alerted_at + channel email; budget decremented", async () => {
    const pair = await seedAlertablePair();
    const spy = sentSpy();
    const state = newAlertInvocationState();
    const decision = await decideAlert({ ...makeDecideArgs(pair, state), channels: spy.channels });
    expect(decision).toEqual({ alerted: true, channel: "email", reason: "alerted via email" });
    expect(spy.invoked).toEqual(["email"]);
    expect(state.remaining).toBe(ALERT_MAX_SENDS_PER_INVOCATION - 1);

    const row = await reloadDiff(pair.diff.id);
    expect(row.alertedAt!.toISOString()).toBe(NOW.toISOString());
    expect(row.alertChannel).toBe("email");

    // payload hygiene (SEC-06): uniform shape, no storage material
    const payload = spy.payloads[0]!;
    expect(payload.event).toBe("visual_diff_alert");
    expect(JSON.stringify(payload)).not.toContain("shots/");
    expect(JSON.stringify(payload)).not.toContain("/api/storage/");
    expect(payload.pixelRatio).toBe(3.2);
    expect(payload.thresholdPct).toBe(2);
  });

  it("share URL included only when a share row exists for the diff", async () => {
    const withShare = await seedAlertablePair();
    const slug = "AbCdEfghij_-0123456789";
    await db.insert(shares).values({ id: newId(), diffId: withShare.diff.id, slug });
    const spyA = sentSpy();
    await decideAlert({ ...makeDecideArgs(withShare), channels: spyA.channels });
    expect(spyA.payloads[0]!.shareUrl).toBe(`http://localhost:3000/d/${slug}`);

    const withoutShare = await seedAlertablePair();
    const spyB = sentSpy();
    await decideAlert({ ...makeDecideArgs(withoutShare), channels: spyB.channels });
    expect("shareUrl" in spyB.payloads[0]!).toBe(false);
  });
});

describe("6 h dedup window (D6)", () => {
  it("DB layer: an alert 3 h ago blocks (zero channels); 7 h ago allows", async () => {
    const blockedPair = await seedAlertablePair();
    await seedAlertedDiff(blockedPair.monitor.id, new Date(NOW.getTime() - 3 * 3600_000), "email");
    const spyA = sentSpy();
    const decisionA = await decideAlert({ ...makeDecideArgs(blockedPair), channels: spyA.channels });
    expect(decisionA).toEqual({ alerted: false, channel: null, reason: "dedup-window" });
    expect(spyA.invoked).toHaveLength(0);

    const allowedPair = await seedAlertablePair();
    await seedAlertedDiff(allowedPair.monitor.id, new Date(NOW.getTime() - 7 * 3600_000), "email");
    const spyB = sentSpy();
    const decisionB = await decideAlert({ ...makeDecideArgs(allowedPair), channels: spyB.channels });
    expect(decisionB).toMatchObject({ alerted: true, channel: "email" });
    expect(spyB.invoked).toEqual(["email"]);
  });

  it("dedup is per-monitor: a stamp on another monitor never blocks", async () => {
    const otherPair = await seedAlertablePair();
    await seedAlertedDiff(otherPair.monitor.id, new Date(NOW.getTime() - 1800_000), "webhook");
    const pair = await seedAlertablePair();
    const spy = sentSpy();
    const decision = await decideAlert({ ...makeDecideArgs(pair), channels: spy.channels });
    expect(decision).toMatchObject({ alerted: true, channel: "email" });
  });

  it("in-memory attempt layer: a FAILED attempt blocks re-alerting within the same invocation", async () => {
    const pair = await seedAlertablePair();
    const spy = failingEmailSpy("skipped"); // email fails, webhook unconfigured
    const state = newAlertInvocationState();
    const first = await decideAlert({ ...makeDecideArgs(pair, state), channels: spy.channels });
    expect(first).toMatchObject({ alerted: false });
    expect(first.reason).toContain("email");
    expect(spy.invoked).toEqual(["email"]); // webhook skipped for free
    // failure left the stamp null (written only on success)
    const afterFirst = await reloadDiff(pair.diff.id);
    expect(afterFirst.alertedAt).toBeNull();

    // second decision in the SAME invocation → dedup, zero further attempts
    const second = await decideAlert({ ...makeDecideArgs(pair, state), channels: spy.channels });
    expect(second).toEqual({ alerted: false, channel: null, reason: "dedup-window" });
    expect(spy.invoked).toEqual(["email"]);
  });
});

describe("per-invocation send cap (≤10, D6)", () => {
  it("11th alert is suppressed with reason invocation-cap", async () => {
    const spy = sentSpy();
    const state = newAlertInvocationState();
    const pairs = [];
    for (let i = 0; i < 11; i += 1) {
      pairs.push(await seedAlertablePair());
    }
    for (const pair of pairs.slice(0, 10)) {
      const decision = await decideAlert({ ...makeDecideArgs(pair, state), channels: spy.channels });
      expect(decision).toMatchObject({ alerted: true });
    }
    expect(state.remaining).toBe(0);
    const eleventh = await decideAlert({ ...makeDecideArgs(pairs[10]!, state), channels: spy.channels });
    expect(eleventh).toEqual({ alerted: false, channel: null, reason: "invocation-cap" });
    expect(spy.invoked).toHaveLength(10);
  });
});

describe("per-channel fallback (email → webhook)", () => {
  it("email fails → webhook delivers → stamped with alert_channel webhook", async () => {
    const pair = await seedAlertablePair();
    const spy = failingEmailSpy("sent");
    const decision = await decideAlert({ ...makeDecideArgs(pair), channels: spy.channels });
    expect(decision).toEqual({ alerted: true, channel: "webhook", reason: "alerted via webhook" });
    expect(spy.invoked).toEqual(["email", "webhook"]);
    const row = await reloadDiff(pair.diff.id);
    expect(row.alertChannel).toBe("webhook");
    expect(row.alertedAt!.toISOString()).toBe(NOW.toISOString());
  });

  it("email fails + webhook unconfigured → not alerted (attempt recorded)", async () => {
    const pair = await seedAlertablePair();
    const spy = failingEmailSpy("skipped");
    const state = newAlertInvocationState();
    const decision = await decideAlert({ ...makeDecideArgs(pair, state), channels: spy.channels });
    expect(decision.alerted).toBe(false);
    expect(decision.reason).toContain("email");
    const row = await reloadDiff(pair.diff.id);
    expect(row.alertedAt).toBeNull();
    expect(row.alertChannel).toBeNull();
    expect(state.attempts.has(pair.monitor.id)).toBe(true);
  });
});

describe("cron pipeline wiring (T24)", () => {
  it("baseline run never alerts; first real diff alerts; a later diff is deduped by the 6 h window", async () => {
    // settle every monitor seeded by earlier tests → none due
    await db.update(monitorsTable).set({ lastRunAt: NOW });
    const controller = createFakeLauncher([
      { screenshotBytes: solidPng(400, 300, WHITE) },
      { screenshotBytes: blockPng(400, 300, { x: 128, y: 64, w: 128, h: 64 }, BLUE) },
      { screenshotBytes: blockPng(400, 300, { x: 128, y: 64, w: 128, h: 64 }, BLUE) },
    ]);
    const monitor = await insertMonitor(db, operator.id, {
      name: "Cron Alert",
      url: "https://cron-alert.test/",
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 * * * *", // hourly — one fire per invocation window
      thresholdPct: 2,
    });
    await db
      .update(monitorsTable)
      .set({ createdAt: new Date("2027-03-01T00:00:00.000Z") })
      .where(eq(monitorsTable.id, monitor.id));

    const payloads: AlertPayload[] = [];
    const channels: AlertChannels = {
      email: async (payload) => {
        payloads.push(payload);
        return { status: "sent" };
      },
      webhook: async () => ({ status: "skipped", reason: "missing-config" }),
    };

    // invocation 1 (03:00 pass): baseline → ratio null → no alert
    const first = await runCronPipeline({
      launcher: controller.launcher,
      storage,
      now: new Date("2027-03-01T03:00:05.000Z"),
      resolve: syntheticDns,
      fetchImpl: syntheticProbe,
      alertChannels: channels,
    });
    expect(first.ran).toBe(1);
    expect(payloads).toHaveLength(0);

    const runRows = await db.select().from(runs).where(eq(runs.monitorId, monitor.id));
    expect(runRows).toHaveLength(1);
    const baselineRunId = runRows[0]!.id;

    // invocation 2 (04:00 pass): real diff → alertable → email sent
    const second = await runCronPipeline({
      launcher: controller.launcher,
      storage,
      now: new Date("2027-03-01T04:00:05.000Z"),
      resolve: syntheticDns,
      fetchImpl: syntheticProbe,
      alertChannels: channels,
    });
    expect(second.ran).toBe(1);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]!.pixelRatio).toBeGreaterThan(2);

    // pin the baseline so the third run diffs against the SAME baseline image
    // (stays alertable) instead of the identical previous run (ratio 0)
    await db.update(monitorsTable).set({ baselineRunId }).where(eq(monitorsTable.id, monitor.id));

    // invocation 3 (05:00 pass): alertable again BUT alerted_at is 1 h old →
    // the 6 h dedup window blocks — zero further channel invocations
    const third = await runCronPipeline({
      launcher: controller.launcher,
      storage,
      now: new Date("2027-03-01T05:00:05.000Z"),
      resolve: syntheticDns,
      fetchImpl: syntheticProbe,
      alertChannels: channels,
    });
    expect(third.ran).toBe(1);
    expect(payloads).toHaveLength(1); // unchanged — dedup blocked the send

    // the stamp landed on invocation 2's diff with the invocation instant
    const diffRows = await db
      .select({ diff: diffs })
      .from(diffs)
      .innerJoin(runs, eq(diffs.runId, runs.id))
      .where(eq(runs.monitorId, monitor.id));
    const stamped = diffRows.map((r) => r.diff).filter((d) => d.alertedAt !== null);
    expect(stamped).toHaveLength(1);
    expect(stamped[0]!.alertChannel).toBe("email");
    expect(stamped[0]!.alertedAt!.toISOString()).toBe("2027-03-01T04:00:05.000Z");
  });

  it("failing channels never block other monitors (loop continues, nothing stamped)", async () => {
    const controller = createFakeLauncher([
      { screenshotBytes: solidPng(300, 200, WHITE) },
      { screenshotBytes: blockPng(300, 200, { x: 96, y: 48, w: 64, h: 48 }, BLUE) },
      { screenshotBytes: solidPng(300, 200, WHITE) },
      { screenshotBytes: blockPng(300, 200, { x: 96, y: 48, w: 64, h: 48 }, BLUE) },
    ]);
    const dead: AlertChannels = {
      email: async () => ({ status: "failed", reason: "email gateway responded HTTP 500" }),
      webhook: async () => ({ status: "failed", reason: "webhook responded HTTP 500" }),
    };
    // settle ALL monitors (incl. the cron-alert monitor above) → none due
    await db.update(monitorsTable).set({ lastRunAt: new Date("2027-03-01T12:00:05.000Z") });
    const created: Monitor[] = [];
    for (let i = 0; i < 2; i += 1) {
      const monitor = await insertMonitor(db, operator.id, {
        name: `Dead Channel ${i}`,
        url: `https://dead-${i}.test/`,
        viewportW: 300,
        viewportH: 200,
        scheduleCron: "0 * * * *",
        thresholdPct: 2,
      });
      await db
        .update(monitorsTable)
        .set({ lastRunAt: new Date("2027-03-01T10:30:00.000Z") }) // fires 11:00/12:00 → due
        .where(eq(monitorsTable.id, monitor.id));
      created.push(monitor);
    }
    const summary = await runCronPipeline({
      launcher: controller.launcher,
      storage,
      now: new Date("2027-03-01T12:00:05.000Z"),
      resolve: syntheticDns,
      fetchImpl: syntheticProbe,
      alertChannels: dead,
    });
    expect(summary.ran).toBe(2);
    expect(summary.failures).toEqual([]); // channel failure ≠ monitor failure
    for (const monitor of created) {
      const diffRows = await db
        .select({ diff: diffs })
        .from(diffs)
        .innerJoin(runs, eq(diffs.runId, runs.id))
        .where(eq(runs.monitorId, monitor.id));
      for (const row of diffRows) {
        expect(row.diff.alertedAt).toBeNull();
        expect(row.diff.alertChannel).toBeNull();
      }
    }
  });
});

describe("decision containment", () => {
  it("a throwing channel is contained → decision failed (never throws)", async () => {
    const pair = await seedAlertablePair();
    const channels: AlertChannels = {
      email: async () => {
        throw new Error("channel exploded");
      },
      webhook: async () => ({ status: "skipped", reason: "missing-config" }),
    };
    const decision = await decideAlert({ ...makeDecideArgs(pair), channels });
    expect(decision.alerted).toBe(false);
    expect(decision.reason).toContain("channel exploded");
    const row = await reloadDiff(pair.diff.id);
    expect(row.alertedAt).toBeNull();
  });
});
