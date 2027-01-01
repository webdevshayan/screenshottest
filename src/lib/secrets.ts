import "server-only";
import { compare, hash } from "bcryptjs";
import { isProductionEnv } from "./env";

// Single secrets module — invariant I1 (ARCHITECTURE §1) and SEC-09.
//
// Every secret env var below is read from `source` EXACTLY ONCE in this file.
// No other module may read these names (allowlist enforced by check:tokens).
//
// Dev/test defaults are documented per-var and apply ONLY outside production.
// In production, a missing required var throws on first access ("boot"),
// never silently degrades. Values never appear in logs or error envelopes —
// error messages name the missing VAR, never its value.

/** BCrypt cost for the boot-time ADMIN_PASSWORD hash (ARCH §10). */
const BCRYPT_COST = 10;

/** Minimum SESSION_SECRET length (chars) — ≥32 required (DATA_MODEL §6). */
export const SESSION_SECRET_MIN_LENGTH = 32;

export interface Secrets {
  /** Operator password (dev default: "dev-operator-password"). */
  adminPassword: string;
  /** Session HMAC secret, ≥32 chars (dev default: fixed 43-char dev string). */
  sessionSecret: string;
  /** Vercel cron bearer secret (dev default: "dev-cron-secret"). */
  cronSecret: string;
  /** Vision provider #1 (absent in this environment — never invented). */
  openaiApiKey: string | undefined;
  /** Vision provider #2 (OpenAI-compatible). */
  openrouterApiKey: string | undefined;
  openrouterModel: string;
  /** Vision provider #3. */
  geminiApiKey: string | undefined;
  geminiModel: string;
  /** Email alert channel — needs ALL of resendApiKey + from + to. */
  resendApiKey: string | undefined;
  alertFromEmail: string | undefined;
  operatorAlertEmail: string | undefined;
  /** Webhook alert channel URL (SSRF-validated at fetch time, T22). */
  alertWebhookUrl: string | undefined;
}

const DEV_DEFAULTS = {
  ADMIN_PASSWORD: "dev-operator-password",
  SESSION_SECRET: "dev-only-session-secret-0123456789abcdef0123456789",
  CRON_SECRET: "dev-cron-secret",
} as const;

const OPENROUTER_MODEL_DEFAULT = "google/gemini-2.0-flash-001";
const GEMINI_MODEL_DEFAULT = "gemini-2.0-flash";

const PROD_REQUIRED = ["ADMIN_PASSWORD", "SESSION_SECRET", "CRON_SECRET"];

let cached: Secrets | null = null;

function readSecrets(
  source: Record<string, string | undefined>,
): Secrets {
  const isProd = isProductionEnv(source);

  // — single read per var (SEC-09) —
  const adminPassword = source.ADMIN_PASSWORD;
  const sessionSecret = source.SESSION_SECRET;
  const cronSecret = source.CRON_SECRET;
  const openaiApiKey = source.OPENAI_API_KEY;
  const openrouterApiKey = source.OPENROUTER_API_KEY;
  const openrouterModel = source.OPENROUTER_MODEL;
  const geminiApiKey = source.GEMINI_API_KEY;
  const geminiModel = source.GEMINI_MODEL;
  const resendApiKey = source.RESEND_API_KEY;
  const alertFromEmail = source.ALERT_FROM_EMAIL;
  const operatorAlertEmail = source.OPERATOR_ALERT_EMAIL;
  const alertWebhookUrl = source.ALERT_WEBHOOK_URL;

  if (isProd) {
    const missing = PROD_REQUIRED.filter((name) => {
      const v = {
        ADMIN_PASSWORD: adminPassword,
        SESSION_SECRET: sessionSecret,
        CRON_SECRET: cronSecret,
      }[name];
      return v === undefined || v.length === 0;
    });
    if (missing.length > 0) {
      throw new Error(
        `Missing required secret environment variables in production: ${missing.join(", ")}`,
      );
    }
  }

  if (sessionSecret !== undefined && sessionSecret.length < SESSION_SECRET_MIN_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be at least ${SESSION_SECRET_MIN_LENGTH} characters`,
    );
  }

  return {
    adminPassword: adminPassword ?? DEV_DEFAULTS.ADMIN_PASSWORD,
    sessionSecret: sessionSecret ?? DEV_DEFAULTS.SESSION_SECRET,
    cronSecret: cronSecret ?? DEV_DEFAULTS.CRON_SECRET,
    openaiApiKey,
    openrouterApiKey,
    openrouterModel: openrouterModel ?? OPENROUTER_MODEL_DEFAULT,
    geminiApiKey,
    geminiModel: geminiModel ?? GEMINI_MODEL_DEFAULT,
    resendApiKey,
    alertFromEmail,
    operatorAlertEmail,
    alertWebhookUrl,
  };
}

/**
 * Parsed secrets. Memoized for the process env; pass an explicit `source`
 * (tests) to bypass the cache.
 */
export function getSecrets(
  source: Record<string, string | undefined> = process.env,
): Secrets {
  if (source !== process.env) {
    return readSecrets(source);
  }
  if (cached === null) {
    cached = readSecrets(process.env);
  }
  return cached;
}

const bootHashCache = new Map<string, Promise<string>>();

/**
 * Boot-hash of ADMIN_PASSWORD (bcrypt, cost 10), computed once per password
 * and cached (ARCH §10). Login always compares against this hash so
 * wrong-password and right-password paths do comparable work.
 */
export function getAdminPasswordHash(
  source: Record<string, string | undefined> = process.env,
): Promise<string> {
  const password = getSecrets(source).adminPassword;
  const existing = bootHashCache.get(password);
  if (existing) {
    return existing;
  }
  const created = hash(password, BCRYPT_COST);
  bootHashCache.set(password, created);
  return created;
}

/** Constant-work password check: bcrypt.compare always runs. */
export async function verifyAdminPassword(
  password: string,
  source: Record<string, string | undefined> = process.env,
): Promise<boolean> {
  const bootHash = await getAdminPasswordHash(source);
  return compare(password, bootHash);
}
