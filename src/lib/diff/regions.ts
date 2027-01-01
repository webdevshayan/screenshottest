import { RegionReportSchema, type Region, type RegionReport } from "@/schemas/regions";

// Region clustering (ARCH §7.5, D11 — the deterministic semantic layer feeding
// BOTH the pixel-only fallback text and the vision prompt):
//   1. grid-mask the changed-pixel mask into 64 px cells, count per cell;
//   2. merge adjacent (4-neighbor) non-empty cells via BFS;
//   3. emit top-5 clusters as bounding boxes { x, y, w, h, changedPx,
//      positionHint } sorted by changedPx desc.
//
// positionHint maps the cluster's bbox center into the canvas ninths; a
// cluster touching all four canvas edges is "full-page".

export const CELL_SIZE_PX = 64;
export const MAX_CLUSTERS = 5;

/**
 * Build the region report from a changed-pixel mask over a width×height
 * canvas. The output is zod-validated at the boundary (RegionReportSchema) so
 * the stored JSON always satisfies the DATA_MODEL §3 contract.
 */
export function buildRegionReport(
  changedMask: Uint8Array,
  width: number,
  height: number,
  pageHeightChangedPx: number,
): RegionReport {
  if (changedMask.length !== width * height) {
    throw new Error("regions: changedMask length does not match canvas size");
  }
  const cols = Math.ceil(width / CELL_SIZE_PX);
  const rows = Math.ceil(height / CELL_SIZE_PX);
  const counts = new Uint32Array(cols * rows);
  for (let i = 0; i < changedMask.length; i++) {
    if (changedMask[i] === 0) continue;
    const x = i % width;
    const y = (i / width) | 0;
    const cell = ((y / CELL_SIZE_PX) | 0) * cols + ((x / CELL_SIZE_PX) | 0);
    counts[cell] = (counts[cell] ?? 0) + 1;
  }

  const clusters = mergeAdjacentCells(counts, cols, rows, width, height);
  clusters.sort(
    (a, b) => b.changedPx - a.changedPx || a.y - b.y || a.x - b.x,
  );
  const report: RegionReport = {
    canvas: { width, height },
    pageHeightChangedPx,
    clusters: clusters.slice(0, MAX_CLUSTERS),
  };
  return RegionReportSchema.parse(report);
}

/** BFS-merge adjacent non-empty cells into pixel-space bounding boxes. */
function mergeAdjacentCells(
  counts: Uint32Array,
  cols: number,
  rows: number,
  width: number,
  height: number,
): Region[] {
  const visited = new Uint8Array(cols * rows);
  const out: Region[] = [];
  for (let start = 0; start < counts.length; start++) {
    if (counts[start] === 0 || visited[start] === 1) continue;
    let minCol = start % cols;
    let maxCol = minCol;
    let minRow = (start / cols) | 0;
    let maxRow = minRow;
    let changedPx = 0;
    const queue: number[] = [start];
    visited[start] = 1;
    while (queue.length > 0) {
      const idx = queue.pop()!;
      const col = idx % cols;
      const row = (idx / cols) | 0;
      changedPx += counts[idx]!;
      if (col < minCol) minCol = col;
      if (col > maxCol) maxCol = col;
      if (row < minRow) minRow = row;
      if (row > maxRow) maxRow = row;
      for (const [ncol, nrow] of [
        [col - 1, row],
        [col + 1, row],
        [col, row - 1],
        [col, row + 1],
      ] as const) {
        if (ncol < 0 || nrow < 0 || ncol >= cols || nrow >= rows) continue;
        const nidx = nrow * cols + ncol;
        if (visited[nidx] === 0 && counts[nidx] !== 0) {
          visited[nidx] = 1;
          queue.push(nidx);
        }
      }
    }
    const x = minCol * CELL_SIZE_PX;
    const y = minRow * CELL_SIZE_PX;
    const w = Math.min((maxCol + 1) * CELL_SIZE_PX, width) - x;
    const h = Math.min((maxRow + 1) * CELL_SIZE_PX, height) - y;
    out.push({
      x,
      y,
      w,
      h,
      changedPx,
      positionHint: positionHintFor(x, y, w, h, width, height),
    });
  }
  return out;
}

/**
 * Canvas-ninths hint from the bbox center; touching all four edges means the
 * change spans the whole page ("full-page").
 */
function positionHintFor(
  x: number,
  y: number,
  w: number,
  h: number,
  width: number,
  height: number,
): Region["positionHint"] {
  if (x === 0 && y === 0 && x + w === width && y + h === height) {
    return "full-page";
  }
  const cx = x + w / 2;
  const cy = y + h / 2;
  const col = cx < width / 3 ? "left" : cx < (2 * width) / 3 ? "center" : "right";
  const row = cy < height / 3 ? "top" : cy < (2 * height) / 3 ? "middle" : "bottom";
  if (row === "middle" && col === "center") {
    return "center";
  }
  return `${row}-${col}` as Region["positionHint"];
}
