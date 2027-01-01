import type { Region } from "@/schemas/regions";

// Vision diff provider interface (ARCHITECTURE §8.1, D1). Providers are tried
// in order by the chain (vision/chain.ts): openai → openrouter → gemini →
// deterministic pixel-only. A vision failure NEVER fails the run (D5) — the
// chain degrades to pixel-only and the outcome is recorded on the diff row.
//
// DEV-19: `pageHeightChangedPx` is an OPTIONAL addition to the §8.1 input —
// ARCH §8.2's pixel-only example text includes the height line, and the
// deterministic report is its only source. Everything else is verbatim.

export type VisionProviderId = "openai" | "openrouter" | "gemini" | "pixel-only";

export interface VisionDiffInput {
  /** Downscaled ≤1024 px long edge (PNG bytes). */
  baseline: Uint8Array;
  /** Downscaled ≤1024 px long edge (PNG bytes). */
  current: Uint8Array;
  /** Diff overlay, downscaled (PNG bytes). */
  overlay: Uint8Array;
  /** Top region clusters (ARCH §7.5) — the model anchors to these. */
  regions: Region[];
  thresholdPct: number;
  pixelRatio: number;
  /** current.height − baseline.height (px; DEV-19 — see module header). */
  pageHeightChangedPx?: number;
}

export interface VisionDiffResult {
  providerId: VisionProviderId;
  /** Plain text, ≤2000 chars, zod-capped — never markdown/HTML (I7). */
  summary: string;
  status: "ok" | "error" | "unavailable";
}

export interface VisionProvider {
  readonly id: VisionProviderId;
  /** Env present (never network) — unconfigured providers are skipped by the chain. */
  isConfigured(): boolean;
  describeDiff(input: VisionDiffInput, signal: AbortSignal): Promise<VisionDiffResult>;
}

/** Hard cap for every vision summary (interface contract + response.ts). */
export const VISION_SUMMARY_MAX_CHARS = 2000;
