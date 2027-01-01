// Minimal ambient types for pngjs 7.0.0 — the package ships no declarations
// (and @types/pngjs is not in the ARCHITECTURE §14 manifest, so a local
// declaration keeps the dependency manifest exact). Only the surface
// src/lib/imaging uses is declared: the constructor + the sync read/write API
// (no streams on the diff hot path — serverless-friendly, ARCH §7.1).
declare module "pngjs" {
  export interface PngImage {
    width: number;
    height: number;
    /** RGBA8 row-major pixel buffer (allocated by the constructor for w,h > 0). */
    data: Buffer;
    gamma: number;
  }

  export interface PngConstructor {
    new (options: { width: number; height: number; fill?: boolean }): PngImage;
    readonly sync: {
      read(buffer: Buffer): PngImage;
      write(png: PngImage): Buffer;
    };
  }

  export const PNG: PngConstructor;
}
