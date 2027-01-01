import pixelmatch from "pixelmatch";
import type { NormalizedPair } from "../imaging/normalize";

// Pixel diff core (ARCH §7.3/§7.4): pixelmatch over the normalized pair with
// the documented threshold 0.1, ratio in percent (0–100), plus the two pixel
// outputs the rest of the engine consumes —
//   overlayRgba: the pixelmatch visualization (red = changed, yellow =
//                anti-aliasing, gray = background) re-encoded as the diff
//                image by the pipeline (diffs/{diffId}.png, ARCH §7.4);
//   changedMask: 1 byte per pixel, 1 = substantial (non-AA) difference —
//                drives region clustering (T18) without re-parsing colors.
//
// Two pixelmatch passes: the default visualization writes gray over unchanged
// pixels (unusable as a mask), diffMask:true leaves them transparent — so the
// second pass over a zeroed buffer yields exactly the changed-pixel set.

export const PIXELMATCH_THRESHOLD = 0.1;

export interface PixelDiffOutcome {
  /** Substantial (non-anti-aliased) mismatching pixel count. */
  diffCount: number;
  /** diffCount / (width·height) × 100 (0–100 real, ARCH §7.3). */
  ratio: number;
  /** RGBA pixelmatch visualization buffer (width·height·4). */
  overlayRgba: Uint8Array;
  /** width·height bytes; 1 = substantial diff pixel, 0 otherwise. */
  changedMask: Uint8Array;
}

export function diffNormalizedPair(
  pair: NormalizedPair,
  threshold: number = PIXELMATCH_THRESHOLD,
): PixelDiffOutcome {
  const { width, height, baseline, current } = pair;
  const len = width * height;
  const overlayRgba = new Uint8Array(len * 4);
  const maskRgba = new Uint8Array(len * 4); // zeroed → diffMask leaves matches transparent

  const diffCount = pixelmatch(baseline, current, overlayRgba, width, height, { threshold });
  pixelmatch(baseline, current, maskRgba, width, height, { threshold, diffMask: true });

  const changedMask = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    changedMask[i] = maskRgba[i * 4 + 3]! > 0 ? 1 : 0;
  }
  return { diffCount, ratio: diffRatio(diffCount, width, height), overlayRgba, changedMask };
}

/** Diff ratio in percent (0–100 real). Empty canvas → 0. */
export function diffRatio(diffCount: number, width: number, height: number): number {
  const total = width * height;
  if (total === 0) {
    return 0;
  }
  return (diffCount / total) * 100;
}

/**
 * Threshold semantics (ARCH §7.6): alertable iff ratio > threshold STRICTLY —
 * equal never alerts; a null ratio (baseline/undecodable run) never alerts.
 */
export function isAlertable(ratio: number | null, thresholdPct: number): boolean {
  return ratio !== null && ratio > thresholdPct;
}
