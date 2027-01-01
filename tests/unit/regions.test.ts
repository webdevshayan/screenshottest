import { describe, expect, it } from "vitest";
import { CELL_SIZE_PX, MAX_CLUSTERS, buildRegionReport } from "@/lib/diff/regions";
import { RegionReportSchema, type Region } from "@/schemas/regions";

// T18 region suite (TEST_PLAN §2.3): 64 px grid-cell math, BFS adjacency
// merge, top-5 cap sorted by changedPx desc, positionHint mapping matrix
// (each zone + full-page), contract conformance.

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function maskFromRects(width: number, height: number, rects: Rect[]): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const rect of rects) {
    for (let dy = 0; dy < rect.h; dy++) {
      for (let dx = 0; dx < rect.w; dx++) {
        const idx = (rect.y + dy) * width + (rect.x + dx);
        if (idx >= 0 && idx < mask.length) mask[idx] = 1;
      }
    }
  }
  return mask;
}

describe("grid-cell math", () => {
  it("64 px cells: a 64×64 block at (960,64) on 1920×1080 → one cluster with exact bbox", () => {
    const mask = maskFromRects(1920, 1080, [{ x: 960, y: 64, w: 64, h: 64 }]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters).toHaveLength(1);
    const cluster = report.clusters[0]!;
    expect(cluster.x).toBe(960);
    expect(cluster.y).toBe(64);
    expect(cluster.w).toBe(64);
    expect(cluster.h).toBe(64);
    expect(cluster.changedPx).toBe(64 * 64);
  });

  it("partial (non-aligned) blocks round OUT to enclosing cells", () => {
    const mask = maskFromRects(1920, 1080, [{ x: 100, y: 100, w: 10, h: 10 }]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters[0]).toMatchObject({ x: 64, y: 64, w: 64, h: 64 });
    expect(report.clusters[0]!.changedPx).toBe(100);
  });

  it("sub-cell canvases still produce one cluster", () => {
    const mask = maskFromRects(40, 40, [{ x: 5, y: 5, w: 3, h: 3 }]);
    const report = buildRegionReport(mask, 40, 40, 0);
    expect(report.clusters[0]).toMatchObject({ x: 0, y: 0, w: 40, h: 40, changedPx: 9 });
    expect(report.canvas).toEqual({ width: 40, height: 40 });
  });

  it("empty mask → zero clusters, canvas + height delta still recorded", () => {
    const report = buildRegionReport(new Uint8Array(200 * 100), 200, 100, -40);
    expect(report.clusters).toEqual([]);
    expect(report.canvas).toEqual({ width: 200, height: 100 });
    expect(report.pageHeightChangedPx).toBe(-40);
  });

  it("mask length mismatch is a programmer error (throws)", () => {
    expect(() => buildRegionReport(new Uint8Array(10), 200, 100, 0)).toThrow();
  });
});

describe("BFS adjacency merge", () => {
  it("cell-adjacent blocks merge into one cluster", () => {
    const mask = maskFromRects(1920, 1080, [
      { x: 0, y: 0, w: 64, h: 64 },
      { x: 64, y: 0, w: 64, h: 64 },
    ]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]).toMatchObject({ x: 0, y: 0, w: 128, h: 64, changedPx: 2 * 64 * 64 });
  });

  it("blocks one empty cell apart stay separate clusters", () => {
    const mask = maskFromRects(1920, 1080, [
      { x: 0, y: 0, w: 64, h: 64 },
      { x: 128, y: 0, w: 64, h: 64 },
    ]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters).toHaveLength(2);
  });

  it("diagonal cells do NOT merge (4-neighbor adjacency)", () => {
    const mask = maskFromRects(1920, 1080, [
      { x: 0, y: 0, w: 64, h: 64 },
      { x: 64, y: 64, w: 64, h: 64 },
    ]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters).toHaveLength(2);
  });

  it("vertical adjacency merges too", () => {
    const mask = maskFromRects(1920, 1080, [
      { x: 320, y: 128, w: 64, h: 64 },
      { x: 320, y: 192, w: 64, h: 64 },
    ]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]).toMatchObject({ x: 320, y: 128, w: 64, h: 128 });
  });
});

describe("top-5 cap and ordering", () => {
  it("emits at most 5 clusters sorted by changedPx desc (ties → top-most, then left-most)", () => {
    // one cluster per every-other cell column (cols 0,2,4,6,8,10,12) so none merge
    const rects: Rect[] = [
      { x: 0, y: 0, w: 64, h: 128 }, // 8192 px → 2 cells tall
      { x: 128, y: 0, w: 64, h: 64 }, // 4096
      { x: 256, y: 0, w: 64, h: 64 }, // 4096 (tie with previous)
      { x: 384, y: 0, w: 32, h: 32 }, // 1024
      { x: 512, y: 0, w: 32, h: 32 }, // 1024 (tie, same row)
      { x: 640, y: 0, w: 16, h: 16 }, // 256
      { x: 768, y: 0, w: 16, h: 16 }, // 256 (tie, same row)
    ];
    const mask = maskFromRects(1920, 1080, rects);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters).toHaveLength(MAX_CLUSTERS);
    const px = report.clusters.map((c) => c.changedPx);
    for (let i = 1; i < px.length; i++) {
      expect(px[i - 1]!).toBeGreaterThanOrEqual(px[i]!);
    }
    // the two 256-px clusters (last ties) are dropped; a tie keeps the left-most first
    expect(px).toEqual([8192, 4096, 4096, 1024, 1024]);
    expect(report.clusters[1]!.x).toBe(128);
    expect(report.clusters[2]!.x).toBe(256);
    expect(report.clusters[3]!.x).toBe(384);
    expect(report.clusters[4]!.x).toBe(512);
  });
});

describe("positionHint mapping matrix", () => {
  const CASES: Array<{ rect: Rect; hint: Region["positionHint"] }> = [
    { rect: { x: 100, y: 100, w: 64, h: 64 }, hint: "top-left" },
    { rect: { x: 960, y: 64, w: 64, h: 64 }, hint: "top-center" },
    { rect: { x: 1700, y: 100, w: 64, h: 64 }, hint: "top-right" },
    { rect: { x: 100, y: 500, w: 64, h: 64 }, hint: "middle-left" },
    { rect: { x: 960, y: 500, w: 64, h: 64 }, hint: "center" },
    { rect: { x: 1700, y: 500, w: 64, h: 64 }, hint: "middle-right" },
    { rect: { x: 100, y: 900, w: 64, h: 64 }, hint: "bottom-left" },
    { rect: { x: 960, y: 900, w: 64, h: 64 }, hint: "bottom-center" },
    { rect: { x: 1700, y: 900, w: 64, h: 64 }, hint: "bottom-right" },
  ];

  it.each(CASES.map((c) => [c.rect, c.hint] as const))(
    "block %o → %s",
    (rect, hint) => {
      const mask = maskFromRects(1920, 1080, [rect]);
      const report = buildRegionReport(mask, 1920, 1080, 0);
      expect(report.clusters[0]!.positionHint).toBe(hint);
    },
  );

  it("a cluster touching all four canvas edges is full-page", () => {
    const mask = new Uint8Array(128 * 128).fill(1);
    const report = buildRegionReport(mask, 128, 128, 0);
    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]!.positionHint).toBe("full-page");
    expect(report.clusters[0]!.w).toBe(128);
    expect(report.clusters[0]!.h).toBe(128);
  });

  it("an edge-hugging cluster that does NOT span the canvas keeps its ninth hint", () => {
    const mask = maskFromRects(1920, 1080, [{ x: 0, y: 0, w: 64, h: 64 }]);
    const report = buildRegionReport(mask, 1920, 1080, 0);
    expect(report.clusters[0]!.positionHint).toBe("top-left");
  });
});

describe("contract conformance (DATA_MODEL §3)", () => {
  it("built reports always validate against RegionReportSchema", () => {
    const mask = maskFromRects(1280, 720, [
      { x: 64, y: 64, w: 128, h: 128 },
      { x: 900, y: 500, w: 64, h: 64 },
    ]);
    const report = buildRegionReport(mask, 1280, 720, 12);
    expect(RegionReportSchema.safeParse(report).success).toBe(true);
    expect(CELL_SIZE_PX).toBe(64);
  });
});
