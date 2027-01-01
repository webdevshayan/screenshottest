import { getAppEnv, getLauncherOverride } from "../env";
import type { BrowserLauncher } from "./types";

// Launcher factory (ARCHITECTURE §5.2): selection is environment-derived,
// launchers are dynamically imported so neither browser stack is loaded on
// the other path — the serverless bundle never touches full `playwright`
// (grep guard), and dev never extracts the sparticuz binary.
//
// Selection rules:
//   LAUNCHER=local|serverless (explicit, via the env module) — wins;
//   VERCEL set (Vercel runtime)            → serverless;
//   LOCAL_LAUNCHER=1 or PLAYWRIGHT_BROWSERS_PATH set → local;
//   default                                → local (dev/test; production is
//   always Vercel, which selects serverless via VERCEL).

export type LauncherSelection = "local" | "serverless";

export function selectLauncher(
  source: Record<string, string | undefined> = process.env,
): LauncherSelection {
  // getAppEnv(source) hits its cache for process.env, parses fresh otherwise —
  // explicit sources keep this unit-testable without env mutation.
  const override = getLauncherOverride(getAppEnv(source));
  if (override !== undefined) {
    return override;
  }
  const vercel = source["VERCEL"];
  if (vercel !== undefined && vercel.length > 0) {
    return "serverless";
  }
  if (source["LOCAL_LAUNCHER"] === "1") {
    return "local";
  }
  const browsersPath = source["PLAYWRIGHT_BROWSERS_PATH"];
  if (browsersPath !== undefined && browsersPath.length > 0) {
    return "local";
  }
  return "local";
}

/**
 * The launcher for this environment. Launchers are loaded lazily — callers
 * (cron pipeline, run-now) never reference the concrete modules. `source` is
 * injectable for tests; production passes nothing (process.env).
 */
export async function getLauncher(
  source: Record<string, string | undefined> = process.env,
): Promise<BrowserLauncher> {
  const selection = selectLauncher(source);
  if (selection === "serverless") {
    const { createServerlessLauncher } = await import("./serverless-launcher");
    return createServerlessLauncher();
  }
  const { createLocalLauncher } = await import("./local-launcher");
  return createLocalLauncher();
}
