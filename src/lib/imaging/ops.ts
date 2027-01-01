import { decodePng, encodePng, type RawImage } from "./png";

// Vision-oriented image ops (BUILD_PLAN T18): crop (bounds clamped, never
// throws) and deterministic nearest-neighbor downscale to ≤1024 px on the
// long edge (ARCH §8.2 — the model never receives full-res images), plus
// re-encode helpers that work straight on PNG bytes.

export const MAX_VISION_EDGE_PX = 1024;

/** Crop with fully clamped bounds — out-of-range rects shrink into the canvas, never throw. */
export function cropImage(
  image: RawImage,
  x: number,
  y: number,
  w: number,
  h: number,
): RawImage {
  const cx = Math.min(Math.max(Math.floor(x), 0), image.width - 1);
  const cy = Math.min(Math.max(Math.floor(y), 0), image.height - 1);
  const cw = Math.min(Math.max(Math.floor(w), 1), image.width - cx);
  const ch = Math.min(Math.max(Math.floor(h), 1), image.height - cy);
  const out = new Uint8Array(cw * ch * 4);
  for (let row = 0; row < ch; row++) {
    const src = ((cy + row) * image.width + cx) * 4;
    out.set(image.data.subarray(src, src + cw * 4), row * cw * 4);
  }
  return { width: cw, height: ch, data: out };
}

/**
 * Nearest-neighbor downscale so the LONG edge is ≤ maxEdge. Images already
 * within the bound are returned unchanged (same reference — cheap, the
 * pipeline re-encodes either way). Pixel-center sampling keeps the mapping
 * deterministic across runs.
 */
export function downscaleImage(image: RawImage, maxEdge: number = MAX_VISION_EDGE_PX): RawImage {
  const long = Math.max(image.width, image.height);
  if (long <= maxEdge) {
    return image;
  }
  const scale = maxEdge / long;
  const newW = Math.max(1, Math.floor(image.width * scale));
  const newH = Math.max(1, Math.floor(image.height * scale));
  const out = new Uint8Array(newW * newH * 4);
  for (let dy = 0; dy < newH; dy++) {
    const sy = Math.min(image.height - 1, Math.floor(((dy + 0.5) * image.height) / newH));
    for (let dx = 0; dx < newW; dx++) {
      const sx = Math.min(image.width - 1, Math.floor(((dx + 0.5) * image.width) / newW));
      const dst = (dy * newW + dx) * 4;
      const src = (sy * image.width + sx) * 4;
      out[dst] = image.data[src]!;
      out[dst + 1] = image.data[src + 1]!;
      out[dst + 2] = image.data[src + 2]!;
      out[dst + 3] = image.data[src + 3]!;
    }
  }
  return { width: newW, height: newH, data: out };
}

/** PNG-bytes convenience: decode → crop → re-encode. */
export function cropPng(bytes: Uint8Array, x: number, y: number, w: number, h: number): Uint8Array {
  return encodePng(cropImage(decodePng(bytes), x, y, w, h));
}

/** PNG-bytes convenience: decode → downscale → re-encode. */
export function downscalePng(bytes: Uint8Array, maxEdge: number = MAX_VISION_EDGE_PX): Uint8Array {
  return encodePng(downscaleImage(decodePng(bytes), maxEdge));
}
