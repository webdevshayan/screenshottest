import { describe, expect, it } from "vitest";
import {
  MAX_VISION_EDGE_PX,
  cropImage,
  cropPng,
  downscaleImage,
  downscalePng,
} from "@/lib/imaging/ops";
import { decodePng } from "@/lib/imaging/png";
import { BLUE, WHITE, gradientImage, paintRect, solidImage, toPng } from "../fixtures/png/synth";

// T18 image-ops suite (TEST_PLAN §2.3): downscale dims for wide/tall extremes,
// crop clamping, determinism, re-encode validity, ops perf (<3 s for a
// 1280×10000 pair).

describe("downscaleImage — long edge ≤ 1024", () => {
  it("wide extreme 3840×2160 → 1024×576", () => {
    const out = downscaleImage({ width: 3840, height: 2160, data: gradientImage(3840, 2160) });
    expect(out.width).toBe(1024);
    expect(out.height).toBe(576);
    expect(out.data.length).toBe(1024 * 576 * 4);
  });

  it("tall extreme 1000×10000 → 102×1024", () => {
    const out = downscaleImage({ width: 1000, height: 10000, data: gradientImage(1000, 10000) });
    expect(out.width).toBe(102);
    expect(out.height).toBe(1024);
  });

  it("2048×10 → 1024×5 (width-bound); 10×2048 → 5×1024", () => {
    expect(downscaleImage({ width: 2048, height: 10, data: gradientImage(2048, 10) })).toMatchObject({ width: 1024, height: 5 });
    expect(downscaleImage({ width: 10, height: 2048, data: gradientImage(10, 2048) })).toMatchObject({ width: 5, height: 1024 });
  });

  it("images already within the bound pass through unchanged (no-op)", () => {
    const img = { width: 800, height: 600, data: gradientImage(800, 600) };
    expect(downscaleImage(img)).toBe(img);
    const exact = { width: MAX_VISION_EDGE_PX, height: MAX_VISION_EDGE_PX, data: gradientImage(1024, 1024) };
    expect(downscaleImage(exact)).toBe(exact);
  });

  it("pixel-center nearest sampling: 2×2 with blue bottom-right → 1×1 is blue", () => {
    const data = solidImage(2, 2, WHITE);
    paintRect(data, 2, 1, 1, 1, 1, BLUE);
    const out = downscaleImage({ width: 2, height: 2, data }, 1);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
    expect([out.data[0], out.data[1], out.data[2]]).toEqual([BLUE.r, BLUE.g, BLUE.b]);
  });

  it("deterministic: same input → byte-identical output", () => {
    const img = { width: 1280, height: 8000, data: gradientImage(1280, 8000) };
    const a = downscaleImage(img);
    const b = downscaleImage(img);
    expect(a.width).toBe(b.width);
    expect(a.height).toBe(b.height);
    expect(a.data).toEqual(b.data);
  });
});

describe("cropImage — bounds clamped, never throws", () => {
  const img = { width: 80, height: 60, data: gradientImage(80, 60) };

  it("interior crop is pixel-exact", () => {
    const crop = cropImage(img, 10, 5, 30, 20);
    expect(crop.width).toBe(30);
    expect(crop.height).toBe(20);
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 30; x++) {
        const d = (y * 30 + x) * 4;
        const s = ((5 + y) * 80 + (10 + x)) * 4;
        expect(crop.data[d]).toBe(img.data[s]);
        expect(crop.data[d + 1]).toBe(img.data[s + 1]);
        expect(crop.data[d + 2]).toBe(img.data[s + 2]);
        expect(crop.data[d + 3]).toBe(img.data[s + 3]);
      }
    }
  });

  it("oversized rect shrinks to the canvas bounds", () => {
    const crop = cropImage(img, -10, -10, 1000, 1000);
    expect(crop.width).toBe(80);
    expect(crop.height).toBe(60);
  });

  it("origin beyond the canvas clamps to a 1×1 corner crop", () => {
    const crop = cropImage(img, 500, 500, 40, 40);
    expect(crop.width).toBe(1);
    expect(crop.height).toBe(1);
    // bottom-right pixel content preserved
    const last = img.data.length - 4;
    expect([crop.data[0], crop.data[1], crop.data[2]]).toEqual([img.data[last], img.data[last + 1], img.data[last + 2]]);
  });

  it("fractional rects are floored deterministically", () => {
    expect(cropImage(img, 5.9, 4.9, 10.5, 8.5)).toMatchObject({ width: 10, height: 8 });
  });
});

describe("PNG-level ops (decode → op → re-encode)", () => {
  it("cropPng round-trips to a valid PNG with clamped bounds", () => {
    const bytes = toPng({ width: 100, height: 80, data: gradientImage(100, 80) });
    const cropped = cropPng(bytes, 10, 10, 50, 40);
    const decoded = decodePng(cropped);
    expect(decoded.width).toBe(50);
    expect(decoded.height).toBe(40);
  });

  it("downscalePng produces a valid PNG at the bounded dims", () => {
    const bytes = toPng({ width: 3840, height: 2160, data: gradientImage(3840, 2160) });
    const out = decodePng(downscalePng(bytes));
    expect(out.width).toBe(1024);
    expect(out.height).toBe(576);
  });

  it("downscalePng is deterministic byte-for-byte", () => {
    const bytes = toPng({ width: 1500, height: 900, data: gradientImage(1500, 900) });
    expect(downscalePng(bytes)).toEqual(downscalePng(bytes));
  });
});

describe("ops performance (T18 AC: 1280×10000 pair < 3 s)", () => {
  it("downscale + re-encode both images of a tall 12.8 MP pair under 3 s", () => {
    const w = 1280;
    const h = 10000;
    const a = toPng({ width: w, height: h, data: paintRect(gradientImage(w, h), w, 100, 100, 200, 400, BLUE) });
    const b = toPng({ width: w, height: h, data: paintRect(gradientImage(w, h), w, 140, 100, 200, 400, BLUE) });

    const start = performance.now();
    const outA = downscalePng(a);
    const outB = downscalePng(b);
    const elapsed = performance.now() - start;

    const dimsA = decodePng(outA);
    const dimsB = decodePng(outB);
    // long edge of each output is the bounded 1024 (1280×10000 → 131×1024)
    expect(Math.max(dimsA.width, dimsA.height)).toBe(MAX_VISION_EDGE_PX);
    expect(Math.max(dimsB.width, dimsB.height)).toBe(MAX_VISION_EDGE_PX);
    expect(elapsed).toBeLessThan(3000);
  }, 30_000);
});
