import { encodePng, decodePng, type RawImage } from "@/lib/imaging/png";

// Synthetic PNG fixtures (TEST_PLAN §6 — generated programmatically, no binary
// blobs in the repo). Used by the imaging/diff unit suites and the diff
// pipeline integration suite.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export const WHITE: Rgb = { r: 255, g: 255, b: 255 };
export const BLACK: Rgb = { r: 0, g: 0, b: 0 };
export const RED: Rgb = { r: 255, g: 0, b: 0 };
export const BLUE: Rgb = { r: 0, g: 0, b: 255 };

/** Solid-fill RGBA image. */
export function solidImage(width: number, height: number, color: Rgb): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color.r;
    data[i + 1] = color.g;
    data[i + 2] = color.b;
    data[i + 3] = 255;
  }
  return data;
}

/** Paint a solid rect (bounds clipped to the canvas) into an RGBA buffer. */
export function paintRect(
  rgba: Uint8Array,
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: Rgb,
): Uint8Array {
  for (let dy = 0; dy < h; dy++) {
    const py = y + dy;
    if (py < 0) continue;
    for (let dx = 0; dx < w; dx++) {
      const px = x + dx;
      if (px < 0) continue;
      const i = (py * width + px) * 4;
      if (i + 3 >= rgba.length) continue;
      rgba[i] = color.r;
      rgba[i + 1] = color.g;
      rgba[i + 2] = color.b;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/** Deterministic axis gradient (r = x mod 256, g = y mod 256, b = (x+y) mod 256). */
export function gradientImage(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = x % 256;
      data[i + 1] = y % 256;
      data[i + 2] = (x + y) % 256;
      data[i + 3] = 255;
    }
  }
  return data;
}

/**
 * Deterministic pseudo-noise image (LCG over r/g/b) — dense changed-pixel
 * layouts for clustering/full-page cases. Same seed → same bytes.
 */
export function noiseImage(width: number, height: number, seed: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  let state = seed >>> 0 || 1;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let i = 0; i < data.length; i += 4) {
    data[i] = next() % 256;
    data[i + 1] = next() % 256;
    data[i + 2] = next() % 256;
    data[i + 3] = 255;
  }
  return data;
}

/** Encode RGBA pixels to PNG bytes (round-trips through the real encoder). */
export function toPng(image: { width: number; height: number; data: Uint8Array }): Uint8Array {
  return encodePng(image);
}

export function solidPng(width: number, height: number, color: Rgb): Uint8Array {
  return toPng({ width, height, data: solidImage(width, height, color) });
}

/** Solid canvas with one painted rect — the canonical "changed block" fixture. */
export function blockPng(
  width: number,
  height: number,
  rect: { x: number; y: number; w: number; h: number },
  blockColor: Rgb,
  baseColor: Rgb = WHITE,
): Uint8Array {
  const data = paintRect(solidImage(width, height, baseColor), width, rect.x, rect.y, rect.w, rect.h, blockColor);
  return toPng({ width, height, data });
}

/** Decode PNG bytes back into a RawImage (test-side convenience; throws on garbage). */
export function decodeOf(png: Uint8Array): RawImage {
  return decodePng(png);
}
