import { z } from "zod";

// Operational (non-secret) environment — DATA_MODEL §6.
//
// Secret env vars (ADMIN_PASSWORD, SESSION_SECRET, CRON_SECRET, provider and
// alert keys, TURSO_*/BLOB tokens) are read in exactly ONE place each:
//   - src/lib/secrets.ts  (auth + provider/alert secrets)
//   - src/db/index.ts     (TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, LOCAL_DB_PATH)
// The allowlist is enforced by `npm run check:tokens` (T04).
//
// SCREENSHOT_ALLOWLIST_HOSTS is parsed here and consumed by src/lib/ssrf.ts
// (T13); env.ts is the single raw reader per the T04 allowlist.

const APP_URL_DESCRIPTION =
  "Public origin used for share/alert links (NEXT_PUBLIC_APP_URL). " +
  "Required in production; defaults to http://localhost:3000 in dev/test.";

const cronWallBudget = z
  .number()
  .int()
  .min(30)
  .max(300)
  .default(280)
  .describe("Cron wall budget seconds (CRON_WALL_BUDGET_S, default 280)");

const cronMaxMonitors = z
  .number()
  .int()
  .min(1)
  .max(50)
  .default(10)
  .describe("Monitors per cron invocation (CRON_MAX_MONITORS, default 10)");

export const appEnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  NEXT_PUBLIC_APP_URL: z
    .string()
    .min(1)
    .max(200)
    .describe(APP_URL_DESCRIPTION),
  CRON_WALL_BUDGET_S: cronWallBudget,
  CRON_MAX_MONITORS: cronMaxMonitors,
  LAUNCHER: z
    .enum(["local", "serverless"])
    .optional()
    .describe("Browser launcher override (LAUNCHER); auto-detect otherwise"),
  SCREENSHOT_ALLOWLIST_HOSTS: z
    .string()
    .max(500)
    .default("")
    .describe(
      "Comma-separated exact hosts whose blocklist check is bypassed. " +
        "Dev/test fixture use ONLY — must be unset in production (SEC-13).",
    ),
});

export type AppEnv = z.infer<typeof appEnvSchema>;

let cachedAppEnv: AppEnv | null = null;

function readAppEnv(source: Record<string, string | undefined>): AppEnv {
  const isProd = isProductionEnv(source);
  const parsed = appEnvSchema.safeParse({
    NODE_ENV: source.NODE_ENV,
    // required in production (loud failure); localhost default in dev/test
    NEXT_PUBLIC_APP_URL:
      source.NEXT_PUBLIC_APP_URL ?? (isProd ? undefined : "http://localhost:3000"),
    CRON_WALL_BUDGET_S: source.CRON_WALL_BUDGET_S
      ? Number(source.CRON_WALL_BUDGET_S)
      : undefined,
    CRON_MAX_MONITORS: source.CRON_MAX_MONITORS
      ? Number(source.CRON_MAX_MONITORS)
      : undefined,
    LAUNCHER: source.LAUNCHER,
    SCREENSHOT_ALLOWLIST_HOSTS: source.SCREENSHOT_ALLOWLIST_HOSTS,
  });
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.map(String).join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration — ${problems}`);
  }
  return parsed.data;
}

/**
 * Parsed operational env. Memoized for the process env; pass an explicit
 * `source` (tests) to bypass the cache. Missing required vars in production
 * throw loudly on first access (never silent degradation).
 */
export function getAppEnv(
  source: Record<string, string | undefined> = process.env,
): AppEnv {
  if (source !== process.env) {
    return readAppEnv(source);
  }
  if (cachedAppEnv === null) {
    cachedAppEnv = readAppEnv(process.env);
  }
  return cachedAppEnv;
}

/** True when running with production semantics (Vercel runtime / builds). */
export function isProductionEnv(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return (source.NODE_ENV ?? "development") === "production";
}

/**
 * SCREENSHOT_ALLOWLIST_HOSTS parsed into a lowercase exact-host list.
 * Empty by default; never bypasses the scheme gate (SEC-01).
 */
export function getAllowlistHosts(env: AppEnv = getAppEnv()): string[] {
  return env.SCREENSHOT_ALLOWLIST_HOSTS.split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
}

/**
 * LAUNCHER override accessor (T14 launcher factory). The env-name member
 * access stays INSIDE this module (check:tokens allowlist); consumers use
 * this function instead of touching env.LAUNCHER.
 */
export function getLauncherOverride(
  env: AppEnv = getAppEnv(),
): "local" | "serverless" | undefined {
  return env.LAUNCHER;
}

/**
 * Cron budgets accessor (T16) — CRON_WALL_BUDGET_S (default 280) and
 * CRON_MAX_MONITORS (default 10). Member access stays inside this module
 * (check:tokens allowlist), same pattern as getLauncherOverride.
 */
export interface CronBudgets {
  wallBudgetS: number;
  maxMonitors: number;
}

export function getCronBudgets(env: AppEnv = getAppEnv()): CronBudgets {
  return { wallBudgetS: env.CRON_WALL_BUDGET_S, maxMonitors: env.CRON_MAX_MONITORS };
}

/**
 * NEXT_PUBLIC_APP_URL accessor (T22/T24 alert consumers) — member access
 * stays inside this module (check:tokens allowlist), same pattern as
 * getLauncherOverride/getCronBudgets.
 */
export function getAppUrl(env: AppEnv = getAppEnv()): string {
  return env.NEXT_PUBLIC_APP_URL;
}

/**
 * Absolute origin for BUILD-TIME metadata only (metadataBase, sitemap.xml,
 * robots.txt) — unlike getAppUrl() this NEVER throws: static generation runs
 * without NEXT_PUBLIC_APP_URL in CI and fresh clones, where the dev default
 * keeps `next build` green (canonical/OG URLs resolve against it; CI serves
 * no traffic). Runtime consumers (share links, alert payloads) keep using
 * getAppUrl(), which still fails loudly in production without the var.
 */
export function getMetadataOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL;
  if (raw !== undefined && raw.length > 0) {
    return raw;
  }
  return "http://localhost:3000";
}
