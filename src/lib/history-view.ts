// Serialized history point (ARCHITECTURE §11 shape) — the /history API
// response item AND the TrendChart prop shape (DEV-24: the server page
// queries the same owner-scoped rows and passes them down, so the chart has
// one data source and no client fetch).

export interface HistoryPointView {
  runId: string;
  /** ISO timestamp. */
  startedAt: string;
  /** null = no diff row (failed run) or baseline/undecodable comparison. */
  diffRatio: number | null;
  thresholdPct: number;
  runStatus: "ok" | "failed" | "timeout";
}

export function serializeHistoryPoint(row: {
  runId: string;
  startedAt: Date;
  diffRatio: number | null;
  thresholdPct: number;
  runStatus: "ok" | "failed" | "timeout";
}): HistoryPointView {
  return {
    runId: row.runId,
    startedAt: row.startedAt.toISOString(),
    diffRatio: row.diffRatio,
    thresholdPct: row.thresholdPct,
    runStatus: row.runStatus,
  };
}
