// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  computeTrendGeometry,
  TrendChart,
  TREND_PAD,
  TREND_VIEW_H,
  TREND_VIEW_W,
} from "@/components/TrendChart";
import type { HistoryPointView } from "@/lib/history-view";

// TrendChart island (BUILD_PLAN T26): exact point math for 0/1/N points,
// honest threshold-line position on the 0–max(100, maxRatio) scale, failing
// points colored, noscript table fallback, accessible summary label.
//
// The noscript fallback is asserted against the SERVER-RENDERED HTML
// (renderToString + DOMParser): React 19 deliberately does not mount
// <noscript> children on the client, and the fallback exists precisely for
// agents that receive the server HTML without executing JS.

function point(runId: string, startedAt: string, diffRatio: number | null): HistoryPointView {
  return { runId, startedAt, diffRatio, thresholdPct: 2, runStatus: diffRatio === null ? "failed" : "ok" };
}

const T0 = "2027-03-01T03:00:00.000Z";
const T1 = "2027-03-01T09:00:00.000Z";
const T2 = "2027-03-01T15:00:00.000Z";

beforeEach(() => cleanup());
afterEach(() => cleanup());

describe("computeTrendGeometry — point math", () => {
  it("0 points → empty coords, yMax 100, threshold on the 100-scale", () => {
    const g = computeTrendGeometry([], 2);
    expect(g.coords).toHaveLength(0);
    expect(g.yMax).toBe(100);
    const innerH = TREND_VIEW_H - TREND_PAD.top - TREND_PAD.bottom;
    expect(g.thresholdY).toBeCloseTo(TREND_PAD.top + (1 - 0.02) * innerH, 6);
  });

  it("1 point → centered on x, y on the honest scale", () => {
    const g = computeTrendGeometry([point("r1", T0, 0)], 2);
    expect(g.coords).toHaveLength(1);
    const innerW = TREND_VIEW_W - TREND_PAD.left - TREND_PAD.right;
    expect(g.coords[0]!.x).toBeCloseTo(TREND_PAD.left + innerW / 2, 6);
    expect(g.coords[0]!.y).toBeCloseTo(TREND_VIEW_H - TREND_PAD.bottom, 6); // ratio 0 → bottom axis
    expect(g.coords[0]!.failing).toBe(false);
  });

  it("N points → time-spread x, ratio-mapped y, failing strictly above threshold", () => {
    const points = [
      point("r1", T0, 0),
      point("r2", T1, 2), // EQUAL threshold — never failing (strict >)
      point("r3", T2, 3.2), // failing
    ];
    const g = computeTrendGeometry(points, 2);
    expect(g.coords).toHaveLength(3);
    const innerW = TREND_VIEW_W - TREND_PAD.left - TREND_PAD.right;

    // x: time-proportional across [T0, T2]
    expect(g.coords[0]!.x).toBeCloseTo(TREND_PAD.left, 6);
    expect(g.coords[1]!.x).toBeCloseTo(TREND_PAD.left + innerW / 2, 6);
    expect(g.coords[2]!.x).toBeCloseTo(TREND_PAD.left + innerW, 6);

    // y: monotone decreasing with ratio on the 0–100 scale (yMax = 100)
    const innerH = TREND_VIEW_H - TREND_PAD.top - TREND_PAD.bottom;
    expect(g.coords[2]!.y).toBeCloseTo(TREND_PAD.top + (1 - 0.032) * innerH, 6);
    expect(g.coords[0]!.failing).toBe(false);
    expect(g.coords[1]!.failing).toBe(false); // equal never fails
    expect(g.coords[2]!.failing).toBe(true);

    // threshold line position honest: failing point sits ABOVE the line
    // (smaller y), below-threshold points BELOW it (larger y)
    expect(g.coords[2]!.y).toBeLessThan(g.thresholdY);
    expect(g.coords[0]!.y).toBeGreaterThan(g.thresholdY);

    // yMax is max(100, maxRatio): a huge ratio stretches the scale past 100
    const stretched = computeTrendGeometry([point("r", T0, 0), point("s", T1, 150)], 2);
    expect(stretched.yMax).toBe(150);
    expect(stretched.coords[1]!.y).toBeCloseTo(TREND_PAD.top, 6); // 150% → top edge
  });
});

describe("TrendChart rendering", () => {
  it("0 points: caption explains, no polyline, threshold line still drawn", () => {
    const { container } = render(<TrendChart points={[]} thresholdPct={2} />);
    expect(container.querySelector("polyline")).toBeNull();
    expect(container.querySelectorAll("circle")).toHaveLength(0);
    expect(container.textContent).toContain("No measured diffs yet");
    expect(container.querySelector("svg")?.getAttribute("role")).toBe("img");
  });

  it("N points: polyline string matches the geometry, failing circle red, equal-threshold not red", () => {
    const points = [
      point("r1", T0, 0),
      point("r2", T1, 2),
      point("r3", T2, 3.2),
    ];
    const g = computeTrendGeometry(points, 2);
    const { container } = render(<TrendChart points={points} thresholdPct={2} />);

    const expected = g.coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe(expected);

    const circles = [...container.querySelectorAll("circle")];
    expect(circles).toHaveLength(3);
    const fills = circles.map((c) => c.getAttribute("fill"));
    expect(fills).toEqual(["#525252", "#525252", "#dc2626"]);
  });

  it("accessible: svg role=img with a summary aria-label", () => {
    const points = [point("r1", T0, 0), point("r2", T1, 3.2)];
    const { container } = render(<TrendChart points={points} thresholdPct={2} />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("role")).toBe("img");
    const label = svg?.getAttribute("aria-label") ?? "";
    expect(label).toContain("Trend chart of 2 runs");
    expect(label).toContain("latest diff ratio 3.20%");
    expect(label).toContain("2% alert threshold");
  });
});

describe("TrendChart SSR fallback (server HTML — the noscript delivery path)", () => {
  function serverDocument(points: HistoryPointView[]): Document {
    const html = renderToString(<TrendChart points={points} thresholdPct={2} />);
    return new DOMParser().parseFromString(html, "text/html");
  }

  it("noscript table mirrors the point data (ARCH §11 non-JS fallback)", () => {
    const points = [point("r1", T0, 0), point("r2", T1, 3.2)];
    const doc = serverDocument(points);
    const table = doc.querySelector("noscript table");
    expect(table).not.toBeNull();
    expect(table!.querySelectorAll("th[scope=\"col\"]")).toHaveLength(3);
    expect(table!.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(table!.textContent).toContain("3.20%");
  });

  it("null-ratio runs appear in the noscript table but are never plotted", () => {
    const points = [point("r0", T0, null), point("r1", T1, 3.2)];
    const doc = serverDocument(points);
    expect(doc.querySelectorAll("circle")).toHaveLength(1);
    const rows = doc.querySelectorAll("noscript table tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("—"); // null ratio renders as em dash
  });
});
