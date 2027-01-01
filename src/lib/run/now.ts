import type { Db } from "@/db";
import { decideAlert, defaultAlertChannels, newAlertInvocationState, type AlertChannels } from "@/lib/alerts/decide";
import { insertRun, updateMonitorForUser, type Monitor, type Run } from "@/db/queries";
import { newId } from "@/db/uuid";
import { runDiffPipeline } from "@/lib/diff/pipeline";
import { getAllowlistHosts } from "@/lib/env";
import { getLauncher } from "@/lib/shot/launcher";
import { capturePage } from "@/lib/shot/capture";
import { hostResolverRulesArg } from "@/lib/shot/host-resolver-rules";
import type { BrowserLauncher } from "@/lib/shot/types";
import { getStorage, type Storage } from "@/lib/storage";
import type { FetchLike, SsrfResolver } from "@/lib/ssrf";
import type { VisionProvider } from "@/lib/vision/types";

// Run-now pipeline body (BUILD_PLAN T28, ARCHITECTURE §2 "/api/monitors/[id]/run"):
// capture → store → diff → (alert) inline for ONE owned monitor. Same
// budgets as the cron per-monitor path (25 s watchdog, ≤8 MB screenshot,
// SSRF pre-flight + per-request gate) — the route keeps maxDuration = 60.
// The body lives in a lib module because Next route files may only export
// handlers + config (DEV-16d). Alerts use a FRESH invocation state (the
// per-invocation send cap applies per action). Never throws for
// per-monitor failures — failures surface as { ok: false, reason }.

export const RUN_NOW_WATCHDOG_MS = 25_000;

export type RunNowOutcome =
  | {
      ok: true;
      runId: string;
      /** null when the diff step failed (run row is still "ok"). */
      diffId: string | null;
      /** null on baseline/undecodable paths — the route surfaces it verbatim. */
      ratio: number | null;
      runStatus: "ok";
    }
  | { ok: false; runId: string; runStatus: "failed" | "timeout"; reason: string };

export interface RunNowOptions {
  db: Db;
  monitor: Monitor;
  /** Owner id (monitor.userId) — scopes the lastRunAt update. */
  userId: string;
  launcher?: BrowserLauncher;
  storage?: Storage;
  resolve?: SsrfResolver;
  fetchImpl?: FetchLike;
  /** Alert channel pair override (tests); default `defaultAlertChannels()`. */
  alertChannels?: AlertChannels;
  /** Vision provider chain override (tests). */
  visionProviders?: VisionProvider[];
  /** Watchdog (default 25 000 ms — ARCH §4.4); injectable for tests. */
  timeoutMs?: number;
}

const ERROR_MESSAGE_MAX = 300;

function truncateReason(reason: string): string {
  return reason.length > ERROR_MESSAGE_MAX ? reason.slice(0, ERROR_MESSAGE_MAX) : reason;
}

export async function runMonitorNow(options: RunNowOptions): Promise<RunNowOutcome> {
  const { db, monitor } = options;
  const runId = newId();
  const startedAt = new Date();
  const startedMs = Date.now();
  const timeoutMs = options.timeoutMs ?? RUN_NOW_WATCHDOG_MS;

  const launcher = options.launcher ?? (await getLauncher());
  const storage = options.storage ?? (await getStorage());
  const handle = await launcher.launch({
    hostResolverRules: hostResolverRulesArg([hostOf(monitor.url)]),
  });

  try {
    const outcome = await capturePage(handle, monitor.url, {
      viewport: { width: monitor.viewportW, height: monitor.viewportH },
      timeoutMs,
      allowlistHosts: getAllowlistHosts(),
      resolve: options.resolve,
      fetchImpl: options.fetchImpl,
    });

    if (outcome.status !== "ok") {
      const runStatus = outcome.status === "timeout" ? "timeout" : "failed";
      const reason = truncateReason(outcome.reason);
      await recordRun(db, {
        runId,
        monitorId: monitor.id,
        status: runStatus,
        httpStatus: outcome.status === "timeout" ? null : outcome.httpStatus,
        errorMessage: reason,
        startedAt,
        durationMs: Date.now() - startedMs,
      });
      await touchMonitor(db, monitor, startedAt);
      return { ok: false, runId, runStatus, reason };
    }

    // ok capture → store → run row → diff → alert
    const screenshotKey = `shots/${monitor.id}/${runId}.png`;
    try {
      await storage.put(screenshotKey, outcome.bytes, "image/png");
    } catch {
      await recordRun(db, {
        runId,
        monitorId: monitor.id,
        status: "failed",
        errorMessage: "storage write failed",
        startedAt,
        durationMs: Date.now() - startedMs,
      });
      await touchMonitor(db, monitor, startedAt);
      return { ok: false, runId, runStatus: "failed", reason: "storage write failed" };
    }

    const runRow = await recordRun(db, {
      runId,
      monitorId: monitor.id,
      status: "ok",
      screenshotKey,
      httpStatus: outcome.httpStatus,
      startedAt,
      durationMs: Date.now() - startedMs,
    });
    await touchMonitor(db, monitor, startedAt);

    const diffOutcome = await runDiffPipeline({
      db,
      storage,
      monitor,
      run: runRow,
      ...(options.visionProviders !== undefined ? { providers: options.visionProviders } : {}),
    });

    if (diffOutcome.ok && diffOutcome.alertable) {
      // inline alert decision — fresh per-invocation state (T28)
      await decideAlert({
        db,
        userId: monitor.userId,
        monitorId: monitor.id,
        monitorName: monitor.name,
        monitorUrl: monitor.url,
        runId: runRow.id,
        diffId: diffOutcome.diff.id,
        ratio: diffOutcome.ratio,
        thresholdPct: monitor.thresholdPct,
        visionSummary: diffOutcome.diff.visionMd,
        state: newAlertInvocationState(),
        channels: options.alertChannels ?? defaultAlertChannels(),
      });
    }

    return {
      ok: true,
      runId,
      diffId: diffOutcome.ok ? diffOutcome.diff.id : null,
      ratio: diffOutcome.ok ? diffOutcome.ratio : null,
      runStatus: "ok",
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

interface RunRecordValues {
  runId: string;
  monitorId: string;
  status: Run["status"];
  screenshotKey?: string | null;
  httpStatus?: number | null;
  errorMessage?: string | null;
  startedAt: Date;
  durationMs: number;
}

async function recordRun(db: Db, values: RunRecordValues): Promise<Run> {
  const { runId, ...rest } = values;
  return insertRun(db, {
    id: runId,
    monitorId: rest.monitorId,
    status: rest.status,
    screenshotKey: rest.screenshotKey ?? null,
    httpStatus: rest.httpStatus ?? null,
    errorMessage: rest.errorMessage ?? null,
    startedAt: rest.startedAt,
    finishedAt: new Date(),
    durationMs: rest.durationMs,
  });
}

async function touchMonitor(db: Db, monitor: Monitor, at: Date): Promise<void> {
  await updateMonitorForUser(db, monitor.id, monitor.userId, { lastRunAt: at });
}
