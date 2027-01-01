import { and, desc, eq, isNotNull, ne, type SQL } from "drizzle-orm";
import { diffs, monitors, runs, shares, users } from "./schema";
import type { Db } from "./index";
import { newId } from "./uuid";
import { generateShareSlug } from "@/lib/slug";
import type { InferSelectModel } from "drizzle-orm";

export type User = InferSelectModel<typeof users>;
export type Monitor = InferSelectModel<typeof monitors>;
export type Run = InferSelectModel<typeof runs>;
export type Diff = InferSelectModel<typeof diffs>;
export type Share = InferSelectModel<typeof shares>;

// Typed, owner-scoped query helpers (SEC-04: scoping is the query, not a
// post-filter). There is deliberately NO unscoped monitor accessor — every
// monitor/run read that originates from a session carries userId and filters
// in the SQL itself. Foreign ids are indistinguishable from unknown ids
// (both yield null → routes answer 404 uniformly).

// ---------------------------------------------------------------------------
// users

/** Get-or-create the single operator row (first successful login). */
export async function getOrCreateOperatorUser(db: Db): Promise<User> {
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.isOperator, true))
    .limit(1);
  const found = existing[0];
  if (found !== undefined) {
    return found;
  }
  const created = await db
    .insert(users)
    .values({ id: newId(), label: "operator", isOperator: true })
    .returning();
  const row = created[0];
  if (row === undefined) {
    throw new Error("operator user insert returned no row");
  }
  return row;
}

/**
 * The single operator row, READ-ONLY (cron path scopes its due-set to it —
 * the only principal in the single-operator MVP). Null when nobody has ever
 * logged in (no monitors can exist → the pipeline reports an empty run).
 */
export async function getOperatorUser(db: Db): Promise<User | null> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.isOperator, true))
    .limit(1);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// monitors (owner-scoped — every function takes userId)

export interface InsertMonitorValues {
  name: string;
  url: string;
  viewportW: number;
  viewportH: number;
  scheduleCron: string;
  thresholdPct: number;
}

/** Owner-scoped by signature: userId is an explicit parameter (SEC-04). */
export async function insertMonitor(
  db: Db,
  userId: string,
  values: InsertMonitorValues,
): Promise<Monitor> {
  const created = await db
    .insert(monitors)
    .values({ id: newId(), userId, ...values })
    .returning();
  const row = created[0];
  if (row === undefined) {
    throw new Error("monitor insert returned no row");
  }
  return row;
}

export async function listMonitorsForUser(
  db: Db,
  userId: string,
): Promise<Monitor[]> {
  return db
    .select()
    .from(monitors)
    .where(eq(monitors.userId, userId))
    .orderBy(desc(monitors.createdAt));
}

export async function getMonitorForUser(
  db: Db,
  id: string,
  userId: string,
): Promise<Monitor | null> {
  const rows = await db
    .select()
    .from(monitors)
    .where(and(eq(monitors.id, id), eq(monitors.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export interface UpdateMonitorPatch {
  name?: string;
  scheduleCron?: string;
  thresholdPct?: number;
  status?: "active" | "paused";
  baselineRunId?: string | null;
  viewportW?: number;
  viewportH?: number;
  /** Advances on every run attempt (even failures — DATA_MODEL §7 prevents
   * immediate re-fire on the recovery pass). */
  lastRunAt?: Date | null;
}

export async function updateMonitorForUser(
  db: Db,
  id: string,
  userId: string,
  patch: UpdateMonitorPatch,
): Promise<Monitor | null> {
  const updated = await db
    .update(monitors)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(monitors.id, id), eq(monitors.userId, userId)))
    .returning();
  return updated[0] ?? null;
}

export async function deleteMonitorForUser(
  db: Db,
  id: string,
  userId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(monitors)
    .where(and(eq(monitors.id, id), eq(monitors.userId, userId)))
    .returning();
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------
// runs + diffs

export interface InsertRunValues {
  /** Explicit id (DATA_MODEL §2: the run id is the storage key component —
   * the cron pipeline generates it before the screenshot put). */
  id?: string;
  monitorId: string;
  status: "ok" | "failed" | "timeout";
  screenshotKey?: string | null;
  httpStatus?: number | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  finishedAt?: Date | null;
  /** Explicit start (cron pipeline back-dates to the capture attempt). */
  startedAt?: Date;
}

export async function insertRun(db: Db, values: InsertRunValues): Promise<Run> {
  const created = await db
    .insert(runs)
    // Spread FIRST, id computed LAST: the old `{ id: values.id ?? newId(),
    // ...values }` let the spread's own `id?: undefined` clobber the computed
    // key (an explicit `id: undefined` is an own property and overwrites).
    .values({ ...values, id: values.id ?? newId() })
    .returning();
  const row = created[0];
  if (row === undefined) {
    throw new Error("run insert returned no row");
  }
  return row;
}

/**
 * An owned ok run — used by the baseline-pin PATCH. The join scopes by the
 * monitor's owner, so a foreign run id is indistinguishable from unknown.
 */
export async function getOwnedOkRunForUser(
  db: Db,
  runId: string,
  userId: string,
): Promise<Run | null> {
  const rows = await db
    .select({ run: runs })
    .from(runs)
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(
      and(
        eq(runs.id, runId),
        eq(monitors.userId, userId),
        eq(runs.status, "ok"),
      ),
    )
    .limit(1);
  const row = rows[0]?.run;
  return row ?? null;
}

/** Latest run of an owned monitor (any status), newest first. */
export async function getLatestRunForMonitor(
  db: Db,
  monitorId: string,
  userId: string,
): Promise<Run | null> {
  const rows = await db
    .select({ run: runs })
    .from(runs)
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(and(eq(runs.monitorId, monitorId), eq(monitors.userId, userId)))
    .orderBy(desc(runs.startedAt))
    .limit(1);
  const row = rows[0]?.run;
  return row ?? null;
}

/** The diff row for a run (at most one — diffs_run_uq). */
export async function getDiffForRun(db: Db, runId: string): Promise<Diff | null> {
  const rows = await db.select().from(diffs).where(eq(diffs.runId, runId)).limit(1);
  return rows[0] ?? null;
}

export interface InsertDiffValues {
  /** Explicit id (DATA_MODEL §2: the diff id is the diff-image key component —
   * the pipeline generates it before the overlay put). */
  id?: string;
  runId: string;
  baselineRunId: string;
  baselineScreenshotKey: string;
  diffPixelRatio: number | null;
  diffImageKey: string | null;
  visionStatus?: "ok" | "pixel_only" | "error" | "skipped";
  visionProvider?: string | null;
  visionMd?: string | null;
  regionReportJson?: unknown;
  /** Alert stamp (T24) — set ONLY when a channel delivery succeeded. */
  alertedAt?: Date | null;
  alertChannel?: string | null;
}

export async function insertDiff(db: Db, values: InsertDiffValues): Promise<Diff> {
  const { id, ...rest } = values;
  const created = await db
    .insert(diffs)
    .values({ ...rest, id: id ?? newId() })
    .returning();
  const row = created[0];
  if (row === undefined) {
    throw new Error("diff insert returned no row");
  }
  return row;
}

// ---------------------------------------------------------------------------
// baseline selection (T21 — ARCH §4.1 "baseline pick")

export interface PickBaselineOptions {
  /** monitors.baseline_run_id pin (null = auto "last ok run"). */
  pinnedRunId?: string | null;
  /** The run being diffed — a run is never its own baseline. */
  excludeRunId?: string | null;
}

/**
 * The baseline run for the next diff of a monitor, owner-scoped (SEC-04):
 * the pinned run when it exists as an OWNED OK run of this monitor, else the
 * newest ok run (both excluding the current run). A missing/foreign/non-ok
 * pinned id falls back to the newest ok run — it never fails the diff.
 * Null → the monitor has no baseline yet (first run becomes the baseline).
 */
export async function pickBaseline(
  db: Db,
  userId: string,
  monitorId: string,
  options: PickBaselineOptions = {},
): Promise<Run | null> {
  const pinnedRunId = options.pinnedRunId;
  if (pinnedRunId !== undefined && pinnedRunId !== null) {
    const pinned = await findBaselineRun(db, userId, monitorId, pinnedRunId, options.excludeRunId);
    if (pinned !== null) {
      return pinned;
    }
    // pinned-but-not-found → fall back to the newest ok run below
  }
  const rows = await db
    .select({ run: runs })
    .from(runs)
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(and(...baselineConditions(userId, monitorId, options.excludeRunId)))
    .orderBy(desc(runs.startedAt))
    .limit(1);
  return rows[0]?.run ?? null;
}

function baselineConditions(
  userId: string,
  monitorId: string,
  excludeRunId: string | null | undefined,
): SQL[] {
  const conditions: SQL[] = [
    eq(runs.monitorId, monitorId),
    eq(monitors.userId, userId),
    eq(runs.status, "ok"),
  ];
  if (excludeRunId !== undefined && excludeRunId !== null) {
    conditions.push(ne(runs.id, excludeRunId));
  }
  return conditions;
}

async function findBaselineRun(
  db: Db,
  userId: string,
  monitorId: string,
  pinnedRunId: string,
  excludeRunId: string | null | undefined,
): Promise<Run | null> {
  const rows = await db
    .select({ run: runs })
    .from(runs)
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(
      and(
        eq(runs.id, pinnedRunId),
        ...baselineConditions(userId, monitorId, excludeRunId),
      ),
    )
    .limit(1);
  return rows[0]?.run ?? null;
}

// ---------------------------------------------------------------------------
// alerts (T24 — ARCH §9 trigger/dedup, D6)

export type AlertChannel = "email" | "webhook";

/**
 * The latest diffs.alerted_at for a monitor, owner-scoped (SEC-04: the join
 * filters by monitors.user_id IN THE SQL). Drives the 6 h alert dedup window
 * (D6). Null when this monitor never alerted.
 */
export async function getLatestAlertedAtForMonitor(
  db: Db,
  monitorId: string,
  userId: string,
): Promise<Date | null> {
  const rows = await db
    .select({ alertedAt: diffs.alertedAt })
    .from(diffs)
    .innerJoin(runs, eq(diffs.runId, runs.id))
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(
      and(
        eq(runs.monitorId, monitorId),
        eq(monitors.userId, userId),
        isNotNull(diffs.alertedAt),
      ),
    )
    .orderBy(desc(diffs.alertedAt))
    .limit(1);
  return rows[0]?.alertedAt ?? null;
}

/**
 * Success stamp on the diff row (ARCH §9: alerted_at/alert_channel written
 * ONLY on a successful channel send; failed attempts leave alerted_at null).
 * diffId is pipeline-internal (never user-supplied input) — the stamp always
 * targets a diff the pipeline itself just produced.
 */
export async function markDiffAlerted(
  db: Db,
  diffId: string,
  channel: AlertChannel,
  at: Date,
): Promise<void> {
  await db.update(diffs).set({ alertedAt: at, alertChannel: channel }).where(eq(diffs.id, diffId));
}

// ---------------------------------------------------------------------------
// history (T25 — ARCH §11: runs ⟕ diffs scoped by owner)

export interface HistoryRow {
  runId: string;
  startedAt: Date;
  runStatus: "ok" | "failed" | "timeout";
  httpStatus: number | null;
  /** null = no diff row (failed run) or baseline/undecodable diff. */
  diffRatio: number | null;
  /** The monitor's threshold — constant across the monitor's rows. */
  thresholdPct: number;
  alertedAt: Date | null;
}

/**
 * The last `limit` runs of an owned monitor ASC by time (newest last), left
 * joined with their diffs (a run has at most one — diffs_run_uq). Owner scope
 * IN THE SQL (SEC-04). Failed runs have no diff and carry diffRatio null —
 * runStatus carries them (DEV-27: "last 50 diffs" = last 50 runs joined with
 * their diffs so failures stay visible in history; the API serializes the
 * pinned §11 shape from these rows).
 */
export async function listHistoryForMonitor(
  db: Db,
  monitorId: string,
  userId: string,
  limit = 50,
): Promise<HistoryRow[]> {
  const rows = await db
    .select({
      runId: runs.id,
      startedAt: runs.startedAt,
      runStatus: runs.status,
      httpStatus: runs.httpStatus,
      diffRatio: diffs.diffPixelRatio,
      thresholdPct: monitors.thresholdPct,
      alertedAt: diffs.alertedAt,
    })
    .from(runs)
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .leftJoin(diffs, eq(diffs.runId, runs.id))
    .where(and(eq(runs.monitorId, monitorId), eq(monitors.userId, userId)))
    .orderBy(desc(runs.startedAt))
    .limit(limit);
  return rows.reverse();
}

/** An owned diff (diffs ⟕ runs ⟕ monitors scoped by the monitor's owner). */
export async function getOwnedDiffForUser(
  db: Db,
  diffId: string,
  userId: string,
): Promise<Diff | null> {
  const rows = await db
    .select({ diff: diffs })
    .from(diffs)
    .innerJoin(runs, eq(diffs.runId, runs.id))
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(and(eq(diffs.id, diffId), eq(monitors.userId, userId)))
    .limit(1);
  return rows[0]?.diff ?? null;
}

// ---------------------------------------------------------------------------
// shares (T27 — ARCH §2, SEC-11; the slug is the ONLY public handle)

export async function getShareBySlug(db: Db, slug: string): Promise<Share | null> {
  const rows = await db.select().from(shares).where(eq(shares.slug, slug)).limit(1);
  return rows[0] ?? null;
}

/** The share row for a diff, if one exists (one share per diff — T27). */
export async function getShareForDiff(db: Db, diffId: string): Promise<Share | null> {
  const rows = await db.select().from(shares).where(eq(shares.diffId, diffId)).limit(1);
  return rows[0] ?? null;
}

/**
 * Create the share row for a diff with a fresh unguessable slug (SEC-11).
 * Retries on a slug collision (shares_slug_uq, ~2⁻⁹⁶ per attempt); any other
 * failure rethrows. diffId is caller-validated as OWNED before this runs.
 */
export async function insertShare(db: Db, diffId: string): Promise<Share> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const created = await db
        .insert(shares)
        .values({ id: newId(), diffId, slug: generateShareSlug() })
        .returning();
      const row = created[0];
      if (row === undefined) {
        throw new Error("share insert returned no row");
      }
      return row;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isSlugCollision = message.includes("shares.slug");
      if (!isSlugCollision || attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error("share slug collision retries exhausted");
}

/**
 * Revoke by slug — owner-scoped join IN THE SQL (SEC-04): a foreign slug is
 * indistinguishable from unknown (both false). True when a row was deleted.
 */
export async function deleteShareBySlug(db: Db, slug: string, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: shares.id })
    .from(shares)
    .innerJoin(diffs, eq(shares.diffId, diffs.id))
    .innerJoin(runs, eq(diffs.runId, runs.id))
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(and(eq(shares.slug, slug), eq(monitors.userId, userId)))
    .limit(1);
  const target = rows[0];
  if (target === undefined) {
    return false;
  }
  const deleted = await db.delete(shares).where(eq(shares.id, target.id)).returning();
  return deleted.length > 0;
}

export interface ShareView {
  share: Share;
  diff: Diff;
  run: Run;
  monitor: Monitor;
}

/**
 * The PUBLIC share view bundle (no session — the slug is the capability):
 * share → diff → run → monitor. Null for unknown/revoked slugs (uniform —
 * no existence leak). Rendered by /d/[slug] with `revalidate = 60`.
 */
export async function getShareViewBySlug(db: Db, slug: string): Promise<ShareView | null> {
  const rows = await db
    .select({ share: shares, diff: diffs, run: runs, monitor: monitors })
    .from(shares)
    .innerJoin(diffs, eq(shares.diffId, diffs.id))
    .innerJoin(runs, eq(diffs.runId, runs.id))
    .innerJoin(monitors, eq(runs.monitorId, monitors.id))
    .where(eq(shares.slug, slug))
    .limit(1);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// dashboard assembly (T09) — owner-scoped by construction

export interface DashboardRowData {
  monitor: Monitor;
  lastRun: Run | null;
  lastDiff: Diff | null;
}

/** Monitors + latest run + its diff for one user. The only dashboard query path. */
export async function getDashboardRows(
  db: Db,
  userId: string,
): Promise<DashboardRowData[]> {
  const userMonitors = await listMonitorsForUser(db, userId);
  const rows: DashboardRowData[] = [];
  for (const monitor of userMonitors) {
    const lastRun = await getLatestRunForMonitor(db, monitor.id, userId);
    const lastDiff = lastRun === null ? null : await getDiffForRun(db, lastRun.id);
    rows.push({ monitor, lastRun, lastDiff });
  }
  return rows;
}
