import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { Client } from "@libsql/client";
import { users, monitors, runs, diffs, shares } from "@/db/schema";
import type { Db } from "@/db/index";
import type { Monitor, User } from "@/db/queries";
import { newId } from "@/db/uuid";
import { setDefaultSsrfResolver } from "@/lib/ssrf";

// Integration test DB helper — ONE tmp file DB per test file (vitest isolates
// module registries per file). Set env BEFORE any getDb() call: helpers run
// in beforeAll, route modules resolve their client lazily on first use.

export const TEST_ADMIN_PASSWORD = "test-operator-password-1";
export const TEST_SESSION_SECRET =
  "test-session-secret-0123456789abcdef0123456789";

/**
 * Synthetic public address returned by the test DNS resolver below. IP-literal
 * targets and blocked literals still go through the real ssrf gates — only
 * NAME resolution is stubbed (DEV-10).
 */
export const TEST_RESOLVED_PUBLIC_IP = "93.184.216.34";

/**
 * DEV-10 test seam: iteration-1 route tests post hostname URLs (example.com
 * etc.); with the real SSRF guard (T13) those would do real DNS. Install a
 * synthetic resolver that answers every hostname with a public IP so the
 * route suites stay network-free. SSRF-specific suites pass their own
 * `resolve` per call and are unaffected by this default.
 */
function installTestSsrfResolver(): void {
  setDefaultSsrfResolver(async () => [
    { address: TEST_RESOLVED_PUBLIC_IP, family: 4 },
  ]);
}

export interface TestDb {
  client: Client;
  db: Db;
  dbPath: string;
  cleanup: () => void;
}

let ctx: TestDb | null = null;

export async function getTestDb(): Promise<TestDb> {
  if (ctx !== null) {
    return ctx;
  }
  installTestSsrfResolver();
  const dir = mkdtempSync(path.join(tmpdir(), "screenshottest-test-"));
  const dbPath = `file:${path.join(dir, "test.db")}`;
  const env = process.env as Record<string, string | undefined>;
  env["LOCAL_DB_PATH"] = dbPath;
  env["NODE_ENV"] = "test";
  env["ADMIN_PASSWORD"] = TEST_ADMIN_PASSWORD;
  env["SESSION_SECRET"] = TEST_SESSION_SECRET;
  env["SCREENSHOT_ALLOWLIST_HOSTS"] = "127.0.0.1";

  // Lazy imports keep module evaluation AFTER the env assignment above.
  const { getDb, getDbClient } = await import("@/db/index");
  const [db, client] = await Promise.all([getDb(), getDbClient()]);
  ctx = {
    client,
    db,
    dbPath,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return ctx;
}

export async function afterAllCleanup(): Promise<void> {
  ctx?.cleanup();
  ctx = null;
}

/** Seed the IDOR-matrix pair directly: A (operator) + B (regular, never via the app). */
export async function seedUsers(
  db: Db,
): Promise<{ userA: User; userB: User }> {
  const a = await db
    .insert(users)
    .values({ id: newId(), label: "operator-a", isOperator: true })
    .returning();
  const b = await db
    .insert(users)
    .values({ id: newId(), label: "user-b", isOperator: false })
    .returning();
  const userA = a[0];
  const userB = b[0];
  if (userA === undefined || userB === undefined) {
    throw new Error("seedUsers insert returned no row");
  }
  return { userA, userB };
}

export interface SeededMonitorChain {
  monitor: Monitor;
  runId: string;
  diffId: string;
  shareId: string;
}

/** Full chain monitor → run → diff → share (for cascade + scoping tests). */
export async function seedMonitorChain(
  db: Db,
  userId: string,
  overrides: Partial<{ url: string; name: string; status: string }> = {},
): Promise<SeededMonitorChain> {
  const monitor = await db
    .insert(monitors)
    .values({
      id: newId(),
      userId,
      name: overrides.name ?? "Example Site",
      url: overrides.url ?? "https://example.com",
      viewportW: 1280,
      viewportH: 720,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    })
    .returning()
    .then((r) => r[0]!);
  const run = await db
    .insert(runs)
    .values({
      id: newId(),
      monitorId: monitor.id,
      status: "ok",
      screenshotKey: `shots/${monitor.id}/${newId()}.png`,
      httpStatus: 200,
      durationMs: 1200,
    })
    .returning()
    .then((r) => r[0]!);
  const diff = await db
    .insert(diffs)
    .values({
      id: newId(),
      runId: run.id,
      baselineRunId: run.id,
      baselineScreenshotKey: `shots/${monitor.id}/${run.id}.png`,
      diffPixelRatio: 0,
      visionStatus: "skipped",
    })
    .returning()
    .then((r) => r[0]!);
  const share = await db
    .insert(shares)
    .values({
      id: newId(),
      diffId: diff.id,
      // 22-char slug-shaped filler; uniqueness guaranteed across seeds
      slug: `${newId()}${newId()}`.replace(/-/g, "").slice(0, 22),
    })
    .returning()
    .then((r) => r[0]!);
  return { monitor, runId: run.id, diffId: diff.id, shareId: share.id };
}

export async function countMonitorsForUser(
  db: Db,
  userId: string,
): Promise<number> {
  return db
    .select()
    .from(monitors)
    .where(and(eq(monitors.userId, userId)))
    .then((rows) => rows.length);
}
