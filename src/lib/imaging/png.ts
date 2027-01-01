import { PNG } from "pngjs";

// PNG imaging primitives (BUILD_PLAN T17, ARCH §7.1) — pngjs decode/encode and
// a dimension probe. Pure JS on purpose: no native image lib on serverless.
// Decodes always produce an OWNED RGBA8 buffer with byteOffset 0 so pixelmatch
// can build aligned Uint32Array views over the pixel data (diff/pixel.ts).

export interface RawImage {
  width: number;
  height: number;
  /** RGBA8, row-major, exactly width·height·4 bytes, owned (byteOffset 0). */
  data: Uint8Array;
}

export interface PngDimensions {
  width: number;
  height: number;
}

const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Sanity cap for the IHDR probe — matches the capture height cap scale (ARCH §5.3). */
const MAX_PROBE_DIMENSION = 100_000;

/**
 * Decode a PNG into an owned RGBA8 buffer. Throws on malformed input — use
 * decodePngSafe when undecodable bytes must degrade (diff ratio null, T21)
 * instead of propagating.
 */
export function decodePng(bytes: Uint8Array): RawImage {
  const png = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  const expected = png.width * png.height * 4;
  if (png.width <= 0 || png.height <= 0 || png.data.length !== expected) {
    throw new Error("png: decoded pixel buffer has unexpected size");
  }
  // fresh copy: exact length + byteOffset 0 (Buffer pooling could misalign views)
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

/** Fail-closed decode: null on ANY error (caller maps to ratio null). */
export function decodePngSafe(bytes: Uint8Array): RawImage | null {
  try {
    return decodePng(bytes);
  } catch {
    return null;
  }
}

/** Encode RGBA8 pixels into PNG bytes. */
export function encodePng(image: { width: number; height: number; data: Uint8Array }): Uint8Array {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return new Uint8Array(PNG.sync.write(png));
}

/**
 * Cheap dimension probe without a full decode: validates the 8-byte PNG
 * signature and reads the IHDR width/height (always the first chunk). Null on
 * anything malformed.
 */
export function probePngDimensions(bytes: Uint8Array): PngDimensions | null {
  if (bytes.length < 24) {
    return null;
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return null;
    }
  }
  // chunk type "IHDR" at bytes 12..15, width/height big-endian at 16..23
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (
    width === 0 ||
    height === 0 ||
    width > MAX_PROBE_DIMENSION ||
    height > MAX_PROBE_DIMENSION
  ) {
    return null;
  }
  return { width, height };
}
