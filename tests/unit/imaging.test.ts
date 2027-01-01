import { describe, expect, it } from "vitest";
import {
  decodePng,
  decodePngSafe,
  encodePng,
  probePngDimensions,
} from "@/lib/imaging/png";
import { normalizePair, type NormalizedPair } from "@/lib/imaging/normalize";
import { diffNormalizedPair } from "@/lib/diff/pixel";
import {
  BLUE,
  WHITE,
  gradientImage,
  noiseImage,
  paintRect,
  solidImage,
  toPng,
} from "../fixtures/png/synth";

// T17 imaging suite (TEST_PLAN §2.3): round-trip fidelity, dimension probe,
// white-pad geometry, and the 12 MP performance smoke (<2 s).

describe("png decode/encode round-trip", () => {
  it("solid fill survives encode → decode byte-exact", () => {
    const data = solidImage(61, 47, BLUE);
    const bytes = toPng({ width: 61, height: 47, data });
    const decoded = decodePng(bytes);
    expect(decoded.width).toBe(61);
    expect(decoded.height).toBe(47);
    expect(decoded.data).toEqual(data);
  });

  it("gradient content survives encode → decode byte-exact", () => {
    const data = gradientImage(333, 129);
    const decoded = decodePng(toPng({ width: 333, height: 129, data }));
    expect(decoded.data).toEqual(data);
  });

  it("noise content survives encode → decode byte-exact", () => {
    const data = noiseImage(97, 53, 42);
    const decoded = decodePng(toPng({ width: 97, height: 53, data }));
    expect(decoded.data).toEqual(data);
  });

  it("encodePng is deterministic (same pixels → same bytes)", () => {
    const a = toPng({ width: 40, height: 30, data: gradientImage(40, 30) });
    const b = toPng({ width: 40, height: 30, data: gradientImage(40, 30) });
    expect(a).toEqual(b);
  });
});

describe("decode failures → null (the only ratio-null source)", () => {
  it("decodePng throws on garbage bytes", () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
  });

  it("decodePngSafe returns null on garbage, truncation, and non-PNG data", () => {
    expect(decodePngSafe(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
    expect(decodePngSafe(new Uint8Array(0))).toBeNull();
    const valid = toPng({ width: 8, height: 8, data: solidImage(8, 8, WHITE) });
    expect(decodePngSafe(valid.slice(0, 12))).toBeNull(); // truncated
    const text = new TextEncoder().encode("<html>not a png</html>");
    expect(decodePngSafe(text)).toBeNull();
  });

  it("decodePngSafe decodes valid PNGs", () => {
    const decoded = decodePngSafe(toPng({ width: 8, height: 8, data: solidImage(8, 8, WHITE) }));
    expect(decoded?.width).toBe(8);
    expect(decoded?.height).toBe(8);
  });
});

describe("probePngDimensions (IHDR probe, no full decode)", () => {
  it("reads dims from a valid PNG", () => {
    const dims = probePngDimensions(toPng({ width: 500, height: 300, data: gradientImage(500, 300) }));
    expect(dims).toEqual({ width: 500, height: 300 });
  });

  it("rejects garbage, truncation, and bad signatures", () => {
    expect(probePngDimensions(new Uint8Array(10))).toBeNull();
    const valid = toPng({ width: 8, height: 8, data: solidImage(8, 8, WHITE) });
    expect(probePngDimensions(valid.slice(0, 20))).toBeNull();
    const tampered = new Uint8Array(valid);
    tampered[0] = 0x00; // break the signature byte
    expect(probePngDimensions(tampered)).toBeNull();
    expect(probePngDimensions(new TextEncoder().encode("GIF89a............"))).toBeNull();
  });
});

describe("normalizePair — white-pad geometry", () => {
  function padRowsOf(image: NormalizedPair, which: "baseline" | "current"): Array<[number, number, number, number]> {
    const data = image[which];
    const rows: Array<[number, number, number, number]> = [];
    const seen = new Set<string>();
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const i = (y * image.width + x) * 4;
        const key = `${data[i]},${data[i + 1]},${data[i + 2]},${data[i + 3]}`;
        if (!seen.has(key)) {
          seen.add(key);
          rows.push([data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!]);
        }
      }
    }
    return rows;
  }

  it("pads the smaller canvas to max dims with white and preserves content", () => {
    const base = { width: 100, height: 80, data: solidImage(100, 80, BLUE) };
    const cur = { width: 120, height: 90, data: paintRect(solidImage(120, 90, WHITE), 120, 0, 0, 40, 40, BLUE) };
    const pair = normalizePair(base, cur);
    expect(pair.width).toBe(120);
    expect(pair.height).toBe(90);
    expect(pair.baseline.length).toBe(120 * 90 * 4);
    expect(pair.current.length).toBe(120 * 90 * 4);
    expect(pair.pageHeightChangedPx).toBe(10);

    // baseline content occupies the top-left 100×80; the pad strip is pure white
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 100; x++) {
        const i = (y * 120 + x) * 4;
        expect(pair.baseline[i]).toBe(BLUE.r);
        expect(pair.baseline[i + 1]).toBe(BLUE.g);
        expect(pair.baseline[i + 2]).toBe(BLUE.b);
      }
    }
    for (let y = 80; y < 90; y++) {
      for (let x = 0; x < 120; x++) {
        const i = (y * 120 + x) * 4;
        expect(pair.baseline[i]).toBe(255);
        expect(pair.baseline[i + 1]).toBe(255);
        expect(pair.baseline[i + 2]).toBe(255);
        expect(pair.baseline[i + 3]).toBe(255);
      }
    }
    // current content untouched (its rect survives padding)
    expect(pair.current[0]).toBe(BLUE.r);
    expect(pair.current[(89 * 120 + 119) * 4]).toBe(255); // bottom-right corner still white
  });

  it("records a negative height delta when the page shrank, zero when equal", () => {
    const tall = { width: 50, height: 200, data: solidImage(50, 200, WHITE) };
    const short = { width: 50, height: 120, data: solidImage(50, 120, WHITE) };
    expect(normalizePair(short, tall).pageHeightChangedPx).toBe(80);
    expect(normalizePair(tall, short).pageHeightChangedPx).toBe(-80);
    expect(normalizePair(short, short).pageHeightChangedPx).toBe(0);
  });

  it("width-only mismatch pads horizontally without scaling", () => {
    const base = { width: 80, height: 50, data: solidImage(80, 50, BLUE) };
    const cur = { width: 160, height: 50, data: solidImage(160, 50, BLUE) };
    const pair = normalizePair(base, cur);
    expect(pair.width).toBe(160);
    expect(pair.height).toBe(50);
    expect(pair.pageHeightChangedPx).toBe(0);
    // pad strip on the right is white
    const i = (25 * 160 + 150) * 4;
    expect([pair.baseline[i], pair.baseline[i + 1], pair.baseline[i + 2]]).toEqual([255, 255, 255]);
  });

  it("padded buffers contain exactly two color classes for a solid-vs-solid pair (content + white)", () => {
    const base = { width: 10, height: 10, data: solidImage(10, 10, BLUE) };
    const cur = { width: 12, height: 11, data: solidImage(12, 11, BLUE) };
    const pair = normalizePair(base, cur);
    expect(padRowsOf(pair, "baseline")).toEqual([
      [0, 0, 255, 255],
      [255, 255, 255, 255],
    ]);
  });
});

describe("12 MP performance smoke (T17 AC: <2 s)", () => {
  it("decode → normalize → diff → overlay encode completes under 2 s", () => {
    const w = 4000;
    const h = 3000; // 12 MP
    const baseBytes = toPng({ width: w, height: h, data: paintRect(solidImage(w, h, WHITE), w, 100, 100, 800, 600, BLUE) });
    const curBytes = toPng({ width: w, height: h, data: paintRect(solidImage(w, h, WHITE), w, 150, 100, 800, 600, BLUE) });

    const start = performance.now();
    const base = decodePng(baseBytes);
    const cur = decodePng(curBytes);
    const pair = normalizePair(base, cur);
    const outcome = diffNormalizedPair(pair);
    const overlayPng = encodePng({ width: pair.width, height: pair.height, data: outcome.overlayRgba });
    const elapsed = performance.now() - start;

    expect(outcome.diffCount).toBeGreaterThan(0);
    expect(overlayPng.length).toBeGreaterThan(0);
    // Surfaced so suite runs log the measured pipeline time against the
    // T17 acceptance budget (never relaxed):
    console.info(`12MP smoke elapsed: ${Math.round(elapsed)}ms (budget 2000ms)`);
    expect(elapsed).toBeLessThan(2000);
  }, 30_000);
});
