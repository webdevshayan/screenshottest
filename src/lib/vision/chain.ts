import { getSecrets } from "@/lib/secrets";
import { createGeminiProvider } from "./gemini";
import { createOpenAiProvider } from "./openai";
import { createOpenRouterProvider } from "./openrouter";
import { createPixelOnlyProvider, PIXEL_ONLY_PROVIDER_ID } from "./pixel-only";
import type { VisionDiffInput, VisionDiffResult, VisionProvider } from "./types";

// Vision provider chain (ARCH §8.2, D1): try configured providers in order —
// openai → openrouter → gemini (wired by the provider modules, T20) — first
// `ok` wins. Provider errors fall through; total degradation (or zero
// configured keys) → the deterministic pixel-only provider, which NEVER
// fails (D5: vision failure never fails a run; never throws into the
// pipeline).
//
// vision_status mapping (DATA_MODEL §2):
//   "ok"         — a configured REMOTE provider produced the summary;
//   "pixel_only" — the deterministic provider produced it (nothing remote was
//                  attempted — e.g. zero keys configured, the default here);
//   "error"      — every configured remote failed; the text is still
//                  pixel-only (the fallback is the last line of defense);
//   "skipped"    — applied by the diff pipeline when vision does not run
//                  (baseline/undecodable runs — ratio null).

export type VisionStatus = "ok" | "pixel_only" | "error" | "skipped";

export interface VisionOutcome extends VisionDiffResult {
  visionStatus: Exclude<VisionStatus, "skipped">;
}

export interface DescribeOptions {
  /** Provider list override (tests); default `defaultVisionProviders()`. */
  providers?: VisionProvider[];
  /** Caller signal (the pipeline passes the per-monitor watchdog signal). */
  signal?: AbortSignal;
}

/**
 * The provider order for the process default chain (ARCH §8.2, D1):
 * openai → openrouter → gemini, each gated on its key via `isConfigured()`
 * (unkeyed providers cost nothing — no network). The pixel-only provider is
 * NOT in the list: the chain falls back to it deterministically when every
 * configured remote fails or none is configured (see describeBestEffort).
 */
export function defaultVisionProviders(): VisionProvider[] {
  const secrets = getSecrets();
  return [
    createOpenAiProvider(secrets),
    createOpenRouterProvider(secrets),
    createGeminiProvider(secrets),
  ];
}

/** Map a chain outcome onto the diffs.vision_status column (DATA_MODEL §2). */
export function visionStatusOf(
  result: VisionDiffResult,
  remoteAttempted: boolean,
): Exclude<VisionStatus, "skipped"> {
  if (result.providerId !== PIXEL_ONLY_PROVIDER_ID) {
    return result.status === "ok" ? "ok" : "error";
  }
  if (result.status !== "ok") {
    return "error"; // even the deterministic provider failed (never expected)
  }
  return remoteAttempted ? "error" : "pixel_only";
}

/**
 * Best-effort vision description — the ONLY entry point the run pipeline
 * uses. Never throws; total degradation lands on the deterministic
 * pixel-only text with the corresponding vision_status.
 */
export async function describeBestEffort(
  input: VisionDiffInput,
  options: DescribeOptions = {},
): Promise<VisionOutcome> {
  const providers = options.providers ?? defaultVisionProviders();
  const signal = options.signal ?? new AbortController().signal;
  let remoteAttempted = false;

  for (const provider of providers) {
    if (!provider.isConfigured()) {
      continue; // env gate — no network, no cost
    }
    if (provider.id !== PIXEL_ONLY_PROVIDER_ID) {
      remoteAttempted = true;
    }
    try {
      const result = await provider.describeDiff(input, signal);
      if (result.status === "ok" && result.summary.length > 0) {
        return { ...result, visionStatus: visionStatusOf(result, remoteAttempted) };
      }
      // "error"/"unavailable"/empty summary → try the next provider
    } catch {
      // provider threw (timeout, network, bug) — degrade to the next one
    }
  }

  // total degradation → deterministic pixel-only (always succeeds)
  const fallback = await createPixelOnlyProvider().describeDiff(input, signal);
  return { ...fallback, visionStatus: visionStatusOf(fallback, remoteAttempted) };
}
