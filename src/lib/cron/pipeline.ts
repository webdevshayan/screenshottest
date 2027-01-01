import { getDb } from "@/db";
import { getOperatorUser, insertRun, listMonitorsForUser, updateMonitorForUser } from "@/db/queries";
import { newId } from "@/db/uuid";
import { getCronBudgets, getAllowlistHosts } from "@/lib/env";
import { getLauncher } from "@/lib/shot/launcher";
import { capturePage } from "@/lib/shot/capture";
import { hostResolverRulesArg } from "@/lib/shot/host-resolver-rules";
import type { BrowserLauncher } from "@/lib/shot/types";
import { getStorage, type Storage } from "@/lib/storage";
import { latestFire } from "@/lib/schedule";
import type { FetchLike, SsrfResolver } from "@/lib/ssrf";
import { runDiffPipeline } from "@/lib/diff/pipeline";
import { decideAlert, defaultAlertChannels, newAlertInvocationState, type AlertChannels } from "@/lib/alerts/decide";
import type { VisionProvider } from "@/lib/vision/types";
import type { Monitor } from "@/db/queries";
import { timingSafeEqual, createHash } from "node:crypto";

// Cron pipeline body (BUILD_PLAN T16) — the route file stays a thin bearer
// gate + GET; everything injectable/testable lives here (FakeLauncher in
// tests, real launcher in production). Budgets per ARCHITECTURE §4.4:
// wall 280 s, ≤10 monitors/invocation, 25 s per-monitor watchdog.

export interface CronFailure {
  monitorId: string;
  reason: string;
}

export interface CronRunSummary {
  ran: number;
  skipped: { paused: number; notDue: number };
  deferred: number;
  failures: CronFailure[];
}

export interface CronRunOptions {
  launcher?: BrowserLauncher;
  storage?: Storage;
  now?: Date;
  wallBudgetS?: number;
  maxMonitors?: number;
  perMonitorTimeoutMs?: number;
  resolve?: SsrfResolver;
  fetchImpl?: FetchLike;
  /** Vision provider chain override (tests); default per DATA_MODEL §6 env. */
  visionProviders?: VisionProvider[];
  /** Alert channel pair override (tests); default `defaultAlertChannels()`. */
  alertChannels?: AlertChannels;
}

const ERROR_MESSAGE_MAX = 300;

function truncateReason(reason: string): string {
  return reason.length > ERROR_MESSAGE_MAX ? `${reason.slice(0, ERROR_MESSAGE_MAX)}` : reason;
}

/**
 * Bearer gate: SHA-256 digest compare via timingSafeEqual — fixed-length,
 * secret-dependent, no early exit on content. Length mismatches (and empty
 * configured secrets) still fail closed.
 */
export function isAuthorizedCronRequest(request: Request, expectedSecret: string): boolean {
  if (expectedSecret.length === 0) {
    return false; // no secret configured → nothing can authorize (fail-closed)
  }
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expectedSecret).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * The pipeline body — injectable for tests (FakeLauncher, tmp DB, synthetic
 * probe fetch); production passes nothing. Never throws into the route for
 * per-monitor failures; only a DB-level failure propagates (→ 503).
 */
export async function runCronPipeline(options: CronRunOptions = {}): Promise<CronRunSummary> {
  const now = options.now ?? new Date();
  // the wall budget measures REAL elapsed time — `now` is only the logical
  // due-check instant (injectable for tests)
  const startMs = Date.now();
  const budgets = getCronBudgets();
  const wallBudgetS = options.wallBudgetS ?? budgets.wallBudgetS;
  const maxMonitors = options.maxMonitors ?? budgets.maxMonitors;
  const perMonitorTimeoutMs = options.perMonitorTimeoutMs ?? 25_000;

  const summary: CronRunSummary = {
    ran: 0,
    skipped: { paused: 0, notDue: 0 },
    deferred: 0,
    failures: [],
  };

  const db = await getDb();
  const operator = await getOperatorUser(db);
  if (operator === null) {
    return summary; // nobody has logged in → no monitors exist
  }

  const monitors = await listMonitorsForUser(db, operator.id);

  interface DueMonitor {
    monitor: Monitor;
    fire: Date;
    orderingKey: number;
  }
  const due: DueMonitor[] = [];
  for (const monitor of monitors) {
    if (monitor.status !== "active") {
      summary.skipped.paused += 1;
      continue;
    }
    const reference = monitor.lastRunAt ?? monitor.createdAt;
    const fire = latestFire(monitor.scheduleCron, reference, now);
    if (fire === null) {
      summary.skipped.notDue += 1;
      continue;
    }
    due.push({ monitor, fire, orderingKey: reference.getTime() });
  }

  // oldest first (last_run_at asc — ARCH §4.1)
  due.sort((a, b) => a.orderingKey - b.orderingKey);
  const overflow = due.slice(maxMonitors);
  summary.deferred += overflow.length;
  const work = due.slice(0, maxMonitors);
  if (work.length === 0) {
    return summary;
  }

  // one browser per invocation, pinned to the due hosts (SEC-02 layer 2)
  const launcher = options.launcher ?? (await getLauncher());
  const hosts = work.map((entry) => hostOf(entry.monitor.url));
  const launchOptions = { hostResolverRules: hostResolverRulesArg(hosts) };
  const handle = await launcher.launch(launchOptions);

  const storage = options.storage ?? (await getStorage());
  // T24 alert wiring: ONE invocation state (dedup attempts + ≤10-send cap)
  // shared across the whole loop (D6). decideAlert never throws and a failing
  // webhook never blocks the other monitors — the summary shape is unchanged.
  const alertState = newAlertInvocationState();
  const alertChannels = options.alertChannels ?? defaultAlertChannels();

  try {
    for (const entry of work) {
      const { monitor, fire } = entry;
      // wall budget checked BEFORE starting each monitor (ARCH §4.4)
      const elapsedMs = Date.now() - startMs;
      if (elapsedMs >= wallBudgetS * 1000) {
        summary.deferred += 1;
        continue;
      }

      const monitorStart = Date.now();
      const runId = newId();
      try {
        const outcome = await capturePage(handle, monitor.url, {
          viewport: { width: monitor.viewportW, height: monitor.viewportH },
          timeoutMs: perMonitorTimeoutMs,
          allowlistHosts: getAllowlistHosts(),
          resolve: options.resolve,
          fetchImpl: options.fetchImpl,
        });

        if (outcome.status === "ok") {
          const screenshotKey = `shots/${monitor.id}/${runId}.png`;
          try {
            await storage.put(screenshotKey, outcome.bytes, "image/png");
          } catch {
            await insertRun(db, {
              id: runId,
              monitorId: monitor.id,
              status: "failed",
              errorMessage: truncateReason("storage write failed"),
              startedAt: new Date(monitorStart),
              finishedAt: new Date(),
              durationMs: Date.now() - monitorStart,
            });
            await updateMonitorForUser(db, monitor.id, operator.id, { lastRunAt: fire });
            summary.failures.push({ monitorId: monitor.id, reason: "storage write failed" });
            continue;
          }
          const runRow = await insertRun(db, {
            id: runId,
            monitorId: monitor.id,
            status: "ok",
            screenshotKey,
            httpStatus: outcome.httpStatus,
            startedAt: new Date(monitorStart),
            finishedAt: new Date(),
            durationMs: Date.now() - monitorStart,
          });
          await updateMonitorForUser(db, monitor.id, operator.id, { lastRunAt: fire });
          // T21 wiring: the completed ok run feeds the diff pipeline (baseline
          // policy + pixel diff + region report + vision chain + diffs row).
          // A diff failure never undoes the run row — it surfaces in failures.
          const diffOutcome = await runDiffPipeline({
            db,
            storage,
            monitor,
            run: runRow,
            ...(options.visionProviders !== undefined
              ? { providers: options.visionProviders }
              : {}),
          });
          if (!diffOutcome.ok) {
            summary.failures.push({
              monitorId: monitor.id,
              reason: truncateReason(diffOutcome.reason),
            });
          } else if (diffOutcome.alertable) {
            // T24: alert decision (strict threshold + 6 h dedup + cap) — a
            // failing channel degrades to a logged no-op, never a loop abort.
            await decideAlert({
              db,
              userId: operator.id,
              monitorId: monitor.id,
              monitorName: monitor.name,
              monitorUrl: monitor.url,
              runId: runRow.id,
              diffId: diffOutcome.diff.id,
              ratio: diffOutcome.ratio,
              thresholdPct: monitor.thresholdPct,
              visionSummary: diffOutcome.diff.visionMd,
              state: alertState,
              channels: alertChannels,
              now,
            });
          }
          summary.ran += 1;
          continue;
        }

        await insertRun(db, {
          id: runId,
          monitorId: monitor.id,
          status: outcome.status === "timeout" ? "timeout" : "failed",
          httpStatus: outcome.status === "timeout" ? null : outcome.httpStatus,
          errorMessage: truncateReason(outcome.reason),
          startedAt: new Date(monitorStart),
          finishedAt: new Date(),
          durationMs: Date.now() - monitorStart,
        });
        await updateMonitorForUser(db, monitor.id, operator.id, { lastRunAt: fire });
        summary.failures.push({ monitorId: monitor.id, reason: truncateReason(outcome.reason) });
      } catch (error) {
        // one bad site can never starve the other nine (ARCH §4.4)
        try {
          await insertRun(db, {
            id: runId,
            monitorId: monitor.id,
            status: "failed",
            errorMessage: truncateReason((error as Error).message || "monitor failed"),
            startedAt: new Date(monitorStart),
            finishedAt: new Date(),
            durationMs: Date.now() - monitorStart,
          });
          await updateMonitorForUser(db, monitor.id, operator.id, { lastRunAt: fire });
        } catch {
          // even the failure row failed (DB gone mid-loop) — stop quietly
        }
        summary.failures.push({
          monitorId: monitor.id,
          reason: truncateReason((error as Error).message || "monitor failed"),
        });
      }
    }
  } finally {
    await handle.close().catch(() => undefined);
  }

  return summary;
}
