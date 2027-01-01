import { describe, expect, it } from "vitest";
import pixelmatch from "pixelmatch";
import { normalizePair } from "@/lib/imaging/normalize";
import {
  PIXELMATCH_THRESHOLD,
  diffNormalizedPair,
  diffRatio,
  isAlertable,
} from "@/lib/diff/pixel";
import { decodePngSafe } from "@/lib/imaging/png";
import {
  BLUE,
  WHITE,
  blockPng,
  decodeOf,
  paintRect,
  solidImage,
  solidPng,
  toPng,
} from "../fixtures/png/synth";

// T17 pixel diff suite (TEST_PLAN §2.3): identical → ratio 0; known-ratio
// block → band assertion; white-pad mismatch path; threshold semantics
// (strictly greater — equal never alerts); pixelmatch 8 ESM import shape.

describe("pixelmatch core — identical images", () => {
  it("identical pair → ratio 0, zero diffs, empty mask", () => {
    const png = blockPng(200, 150, { x: 10, y: 10, w: 30, h: 30 }, BLUE);
    const img = decodeOf(png);
    const outcome = diffNormalizedPair(normalizePair(img, img));
    expect(outcome.diffCount).toBe(0);
    expect(outcome.ratio).toBe(0);
    expect(outcome.changedMask.every((v) => v === 0)).toBe(true);
  });
});

describe("pixelmatch core — known ratio", () => {
  it("10% solid block change → ratio within the ±0.5% band", () => {
    // 63×64 = 4032 px of 200×200 (40000) = 10.08%
    const base = decodeOf(solidPng(200, 200, WHITE));
    const cur = decodeOf(blockPng(200, 200, { x: 20, y: 20, w: 63, h: 64 }, BLUE));
    const outcome = diffNormalizedPair(normalizePair(base, cur));
    expect(outcome.ratio).toBeGreaterThanOrEqual(9.5);
    expect(outcome.ratio).toBeLessThanOrEqual(10.5);
    // the mask reproduces the counted diffs (same two-pass logic)
    let maskOnes = 0;
    for (const v of outcome.changedMask) maskOnes += v;
    expect(maskOnes).toBe(outcome.diffCount);
    // overlay visualization: changed pixels are the diff color (red), background stays gray/white
    const changedIdx = outcome.changedMask.indexOf(1);
    expect(changedIdx).toBeGreaterThan(0);
    const p = changedIdx * 4;
    expect(outcome.overlayRgba[p]).toBe(255); // red channel of diffColor
  });

  it("small shift of a solid block → diffs concentrated at the edges (most of the block matches)", () => {
    const base = decodeOf(blockPng(300, 300, { x: 50, y: 50, w: 100, h: 100 }, BLUE));
    const cur = decodeOf(blockPng(300, 300, { x: 60, y: 50, w: 100, h: 100 }, BLUE));
    const outcome = diffNormalizedPair(normalizePair(base, cur));
    // moved 10 px: two 100×10 strips (minus overlap corners) — well below the full 10k block
    expect(outcome.ratio).toBeGreaterThan(0.3);
    expect(outcome.ratio).toBeLessThan(3);
  });
});

describe("pixelmatch core — dimension mismatch path", () => {
  it("padded height delta produces diffs in the pad strip and records pageHeightChangedPx", () => {
    const basePng = toPng({ width: 100, height: 80, data: solidImage(100, 80, WHITE) });
    const curData = paintRect(solidImage(120, 90, WHITE), 120, 40, 84, 20, 6, BLUE); // content below the old bottom
    const curPng = toPng({ width: 120, height: 90, data: curData });
    const base = decodeOf(basePng);
    const cur = decodeOf(curPng);
    const pair = normalizePair(base, cur);
    expect(pair.pageHeightChangedPx).toBe(10);
    const outcome = diffNormalizedPair(pair);
    expect(outcome.ratio).toBeGreaterThan(0);
    expect(outcome.ratio).toBeLessThan(2); // 20×6 rect over a 120×90 canvas ≈ 1.11%
    // the changed region is inside the padded strip (y ≥ 80)
    const first = outcome.changedMask.indexOf(1);
    expect(first).toBeGreaterThanOrEqual(80 * 120);
  });

  it("ratio is null ONLY via undecodable input (decodePngSafe) — decodable pairs always yield a number", () => {
    expect(decodePngSafe(new Uint8Array([0x13, 0x37, 0x00, 0x42]))).toBeNull();
    const img = decodeOf(toPng({ width: 4, height: 4, data: solidImage(4, 4, WHITE) }));
    const outcome = diffNormalizedPair(normalizePair(img, img));
    expect(typeof outcome.ratio).toBe("number");
  });
});

describe("diffRatio math", () => {
  it("converts count → percent over the pixel total", () => {
    expect(diffRatio(0, 100, 100)).toBe(0);
    expect(diffRatio(10, 10, 10)).toBe(10);
    expect(diffRatio(1, 2, 2)).toBe(25);
    expect(diffRatio(5, 0, 0)).toBe(0); // degenerate canvas never divides by zero
  });
});

describe("threshold semantics (ARCH §7.6 — strictly greater)", () => {
  it("equal ratio never alerts; any excess does; null never alerts", () => {
    expect(isAlertable(2, 2)).toBe(false);
    expect(isAlertable(2.0001, 2)).toBe(true);
    expect(isAlertable(0, 0.1)).toBe(false);
    expect(isAlertable(null, 0.1)).toBe(false);
    expect(isAlertable(100, 100)).toBe(false);
    expect(isAlertable(100.1, 100)).toBe(true);
    expect(isAlertable(20, 10)).toBe(true);
  });

  it("pixelmatch threshold default is 0.1 as documented (ARCH §7.3)", () => {
    expect(PIXELMATCH_THRESHOLD).toBe(0.1);
  });
});

describe("pixelmatch 8 ESM import (type: module)", () => {
  it("default export is the compare function; options object is honored", () => {
    expect(typeof pixelmatch).toBe("function");
    const a = new Uint8Array(4 * 4).fill(255);
    const b = new Uint8Array(4 * 4).fill(255);
    b[0] = 0;
    const count = pixelmatch(a, b, null, 2, 2, { threshold: 0.1 });
    expect(count).toBe(1);
  });
});
