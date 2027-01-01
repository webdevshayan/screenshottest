import type { VisionDiffInput, VisionDiffResult, VisionProvider } from "./types";
import { VISION_SUMMARY_MAX_CHARS } from "./types";

// Deterministic pixel-only vision provider (ARCH §8.2, D1, D11): renders the
// region report into a plain-text QA summary — zero network, zero keys, ALWAYS
// succeeds. This is the product's floor: the vision chain degrades here when
// no remote provider is configured (the default in this environment) or when
// every configured remote fails.

export const PIXEL_ONLY_PROVIDER_ID = "pixel-only" as const;

/** Thousands-grouped integer formatting (deterministic across locales). */
export function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatPct(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Deterministic region-report → plain text (≤2000 chars). Pure function so
 * the pipeline and tests can assert the exact wording.
 */
export function renderPixelOnlySummary(input: VisionDiffInput): string {
  const ratio = formatPct(input.pixelRatio);
  const threshold = formatPct(input.thresholdPct);
  const lines: string[] = [];

  if (input.regions.length === 0) {
    lines.push(
      `No visual changes detected — ${ratio}% of pixels differ from the baseline (threshold ${threshold}%).`,
    );
  } else {
    lines.push(
      `${input.regions.length} region${input.regions.length === 1 ? "" : "s"} changed, ` +
        `${ratio}% of pixels differ from the baseline (threshold ${threshold}%):`,
    );
    for (const region of input.regions) {
      lines.push(
        `- region at ${region.positionHint} (${region.w}x${region.h}): ` +
          `${groupThousands(region.changedPx)} changed px`,
      );
    }
  }
  if (input.pageHeightChangedPx !== undefined && input.pageHeightChangedPx !== 0) {
    lines.push(`page height changed by ${input.pageHeightChangedPx} px`);
  }
  return clampSummary(lines.join("\n"));
}

/** Enforce the ≤2000-char interface cap with an explicit truncation marker. */
export function clampSummary(summary: string): string {
  if (summary.length <= VISION_SUMMARY_MAX_CHARS) {
    return summary;
  }
  return `${summary.slice(0, VISION_SUMMARY_MAX_CHARS - "… [truncated]".length)}… [truncated]`;
}

export function createPixelOnlyProvider(): VisionProvider {
  const provider: VisionProvider = {
    id: PIXEL_ONLY_PROVIDER_ID,
    // deterministic — no env, no network, always available
    isConfigured: () => true,
    describeDiff: async (input: VisionDiffInput): Promise<VisionDiffResult> => {
      // "always succeeds": even a pathological input degrades to a ratio line
      let summary: string;
      try {
        summary = renderPixelOnlySummary(input);
      } catch {
        summary = `Visual diff recorded: ${formatPct(input.pixelRatio)}% of pixels differ (threshold ${formatPct(input.thresholdPct)}%).`;
      }
      return { providerId: PIXEL_ONLY_PROVIDER_ID, summary, status: "ok" };
    },
  };
  return provider;
}
