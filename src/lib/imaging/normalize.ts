import type { RawImage } from "./png";

// Dimension normalization (ARCH §7.2): page height (or width) changes between
// baseline and current are reconciled by WHITE-PADDING the smaller canvas up
// to max(w)×max(h) — never scaled (no anti-alias artifacts in the diff). The
// height delta is recorded for the region report (DATA_MODEL §3).

export interface NormalizedPair {
  width: number;
  height: number;
  /** Baseline RGBA padded to width×height with white. */
  baseline: Uint8Array;
  /** Current RGBA padded to width×height with white. */
  current: Uint8Array;
  /** current.height − baseline.height (negative when the page shrank). */
  pageHeightChangedPx: number;
}

export function normalizePair(baseline: RawImage, current: RawImage): NormalizedPair {
  const width = Math.max(baseline.width, current.width);
  const height = Math.max(baseline.height, current.height);
  return {
    width,
    height,
    baseline: padWhite(baseline, width, height),
    current: padWhite(current, width, height),
    pageHeightChangedPx: current.height - baseline.height,
  };
}

/** Copy `image` into a white-filled width×height RGBA buffer. */
function padWhite(image: RawImage, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4).fill(0xff);
  if (image.width === width && image.height === height) {
    out.set(image.data);
    return out;
  }
  const rowBytes = image.width * 4;
  for (let y = 0; y < image.height; y++) {
    const src = y * rowBytes;
    out.set(image.data.subarray(src, src + rowBytes), y * width * 4);
  }
  return out;
}
