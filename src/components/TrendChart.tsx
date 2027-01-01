"use client";

import type { HistoryPointView } from "@/lib/history-view";

// TrendChart (ARCHITECTURE §11, BUILD_PLAN T26): dependency-free inline SVG
// line chart — x = startedAt, y = diff ratio (%), dashed threshold line,
// failing points (ratio > threshold) colored. Zero chart libraries (the
// bundle budget is CI-enforced, T26/T30).
//
// DEV-24: the island receives the history as PROPS — the server page queries
// the same owner-scoped rows the /history API serializes, so there is no
// client fetch round-trip and no loading state; the /history API remains the
// external trend-data contract. Non-JS fallback: the same data renders as a
// <table> inside <noscript>. Geometry is exported as a pure function so tests
// assert exact coordinates.

export const TREND_VIEW_W = 600;
export const TREND_VIEW_H = 200;
export const TREND_PAD = { left: 46, right: 12, top: 16, bottom: 26 } as const;

const FAILING_COLOR = "#dc2626";
const LINE_COLOR = "#525252";
const AXIS_COLOR = "#d4d4d4";
const LABEL_COLOR = "#737373";

export interface TrendCoord {
  runId: string;
  startedAt: string;
  x: number;
  y: number;
  ratio: number;
  failing: boolean;
}

export interface TrendGeometry {
  /** Plotted points (runs with a measured ratio), ASC in time. */
  coords: TrendCoord[];
  /** y pixel of the dashed threshold line. */
  thresholdY: number;
  /** Scale maximum: max(100, maxRatio) (ARCH §11). */
  yMax: number;
}

function yOf(ratio: number, yMax: number): number {
  const innerH = TREND_VIEW_H - TREND_PAD.top - TREND_PAD.bottom;
  return TREND_PAD.top + (1 - ratio / yMax) * innerH;
}

/**
 * Pure geometry: scale 0–max(100, maxRatio) on y; time-spread on x across the
 * plotted points (a single point centers). Failing = ratio > threshold
 * STRICTLY (equal never alerts).
 */
export function computeTrendGeometry(
  points: HistoryPointView[],
  thresholdPct: number,
): TrendGeometry {
  const plotted = points.filter((p) => p.diffRatio !== null);
  const maxRatio = plotted.reduce((acc, p) => Math.max(acc, p.diffRatio!), 0);
  const yMax = Math.max(100, maxRatio);
  const innerW = TREND_VIEW_W - TREND_PAD.left - TREND_PAD.right;

  let minT = 0;
  let maxT = 0;
  if (plotted.length > 0) {
    minT = Date.parse(plotted[0]!.startedAt);
    maxT = Date.parse(plotted[plotted.length - 1]!.startedAt);
  }
  const span = maxT - minT;

  const coords = plotted.map((p) => {
    const t = Date.parse(p.startedAt);
    const x = TREND_PAD.left + (span === 0 ? innerW / 2 : ((t - minT) / span) * innerW);
    return {
      runId: p.runId,
      startedAt: p.startedAt,
      x,
      y: yOf(p.diffRatio!, yMax),
      ratio: p.diffRatio!,
      failing: p.diffRatio! > thresholdPct,
    };
  });

  return { coords, thresholdY: yOf(thresholdPct, yMax), yMax };
}

function summaryLabel(points: HistoryPointView[], thresholdPct: number, yMax: number): string {
  const measured = points.filter((p) => p.diffRatio !== null);
  const latest = measured.length > 0 ? measured[measured.length - 1]! : null;
  const latestText =
    latest === null
      ? "no measured diff yet"
      : `latest diff ratio ${latest.diffRatio!.toFixed(2)}%`;
  return `Trend chart of ${points.length} runs, ${measured.length} measured, ${latestText} against a ${thresholdPct}% alert threshold (scale 0 to ${yMax}%)`;
}

const TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function TrendChart({
  points,
  thresholdPct,
}: {
  points: HistoryPointView[];
  thresholdPct: number;
}) {
  const { coords, thresholdY, yMax } = computeTrendGeometry(points, thresholdPct);
  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const innerW = TREND_VIEW_W - TREND_PAD.left - TREND_PAD.right;
  const axisBottom = TREND_VIEW_H - TREND_PAD.bottom;

  return (
    <figure className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label={summaryLabel(points, thresholdPct, yMax)}
        viewBox={`0 0 ${TREND_VIEW_W} ${TREND_VIEW_H}`}
        className="trend-enter w-full"
        data-testid="trend-chart"
      >
        {/* axes + y scale labels (0% and yMax%) */}
        <line x1={TREND_PAD.left} y1={TREND_PAD.top} x2={TREND_PAD.left} y2={axisBottom} stroke={AXIS_COLOR} />
        <line x1={TREND_PAD.left} y1={axisBottom} x2={TREND_PAD.left + innerW} y2={axisBottom} stroke={AXIS_COLOR} />
        <text x={4} y={TREND_PAD.top + 4} fontSize="10" fill={LABEL_COLOR}>
          {yMax}%
        </text>
        <text x={4} y={axisBottom} fontSize="10" fill={LABEL_COLOR}>
          0%
        </text>

        {/* dashed threshold line — honest position on the same scale */}
        <line
          x1={TREND_PAD.left}
          y1={thresholdY}
          x2={TREND_PAD.left + innerW}
          y2={thresholdY}
          stroke={LABEL_COLOR}
          strokeDasharray="4 4"
        />
        <text x={TREND_PAD.left + innerW - 4} y={thresholdY - 4} fontSize="10" fill={LABEL_COLOR} textAnchor="end">
          threshold {thresholdPct}%
        </text>

        {/* time labels (first/last plotted point) */}
        {coords.length > 0 ? (
          <>
            <text x={TREND_PAD.left} y={TREND_VIEW_H - 8} fontSize="10" fill={LABEL_COLOR}>
              {TIME_FMT.format(Date.parse(coords[0]!.startedAt))}
            </text>
            <text
              x={TREND_PAD.left + innerW}
              y={TREND_VIEW_H - 8}
              fontSize="10"
              fill={LABEL_COLOR}
              textAnchor="end"
            >
              {TIME_FMT.format(Date.parse(coords[coords.length - 1]!.startedAt))}
            </text>
          </>
        ) : null}

        {coords.length >= 2 ? (
          <polyline
            points={polylinePoints}
            fill="none"
            stroke={LINE_COLOR}
            strokeWidth="2"
            strokeLinejoin="round"
          />
        ) : null}

        {coords.map((c) => (
          <circle key={c.runId} cx={c.x} cy={c.y} r={4} fill={c.failing ? FAILING_COLOR : LINE_COLOR}>
            <title>{`run ${c.runId}: ${c.ratio.toFixed(2)}%`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="text-xs text-neutral-600">
        {coords.length === 0
          ? "No measured diffs yet — the chart fills in after the first comparison run."
          : `${coords.length} measured run${coords.length === 1 ? "" : "s"} plotted; failing points (ratio above threshold) are red.`}
      </figcaption>

      {/* Non-JS fallback: the same data as a table (ARCH §11) */}
      <noscript>
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Trend data — one row per run</caption>
          <thead>
            <tr>
              <th scope="col">Started (UTC)</th>
              <th scope="col">Status</th>
              <th scope="col">Diff ratio</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.runId}>
                <td>{p.startedAt}</td>
                <td>{p.runStatus}</td>
                <td>{p.diffRatio === null ? "—" : `${p.diffRatio.toFixed(2)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </noscript>
    </figure>
  );
}
