import { Badge, statusTone } from "@/components/ui/Badge";
import { MonitorActions } from "@/components/MonitorActions";
import { CaptureFailureRow, FirstRunBaselineNote } from "@/components/EmptyState";

// Server-rendered monitor list. Rows are assembled server-side from
// owner-scoped queries only (getDashboardRows) — the component renders
// exactly what it is given, so foreign rows can never leak in here.
// Partial states (T28): ok run without a diff → first-run-as-baseline
// explainer; failed/timeout latest run → capture-failure row.

export interface DashboardRow {
  monitor: {
    id: string;
    name: string;
    url: string;
    viewportW: number;
    viewportH: number;
    scheduleCron: string;
    thresholdPct: number;
    status: "active" | "paused";
    baselineRunId: string | null;
  };
  lastRun: {
    id: string;
    status: "ok" | "failed" | "timeout";
    startedAt: string;
    screenshotKey: string | null;
    errorMessage: string | null;
  } | null;
  lastDiff: {
    id: string;
    diffPixelRatio: number | null;
  } | null;
}

export function MonitorList({ rows }: { rows: DashboardRow[] }) {
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-neutral-300 bg-white p-8 text-center">
        <p className="text-sm font-medium">No monitors yet</p>
        <p className="mx-auto mt-2 max-w-md text-sm text-neutral-600">
          Add your first site with the form above. The first capture becomes
          the baseline; checks run at the next scheduled pass — twice daily at
          03:00 and 15:00 UTC on the current plan.
        </p>
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-3">
      {rows.map((row) => (
        <li
          key={row.monitor.id}
          className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">{row.monitor.name}</p>
              <p className="text-xs text-neutral-500">{row.monitor.url}</p>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={statusTone(row.monitor.status)}>{row.monitor.status}</Badge>
              {row.lastRun !== null ? (
                <Badge tone={statusTone(row.lastRun.status)}>
                  last run: {row.lastRun.status}
                </Badge>
              ) : (
                <Badge tone="muted">never run</Badge>
              )}
              {row.lastDiff?.diffPixelRatio != null ? (
                <Badge tone={row.lastDiff.diffPixelRatio > row.monitor.thresholdPct ? "error" : "ok"}>
                  {row.lastDiff.diffPixelRatio.toFixed(2)}% changed
                </Badge>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-neutral-600">
            <span>
              viewport {row.monitor.viewportW}×{row.monitor.viewportH}
            </span>
            <span>schedule {row.monitor.scheduleCron}</span>
            <span>threshold {row.monitor.thresholdPct}%</span>
            {row.lastRun !== null ? (
              <span>last run {row.lastRun.startedAt}</span>
            ) : null}
          </div>
          {row.lastRun !== null && row.lastRun.status !== "ok" ? (
            <CaptureFailureRow
              status={row.lastRun.status}
              reason={row.lastRun.errorMessage}
              startedAt={row.lastRun.startedAt}
            />
          ) : null}
          {row.lastRun !== null &&
          row.lastRun.status === "ok" &&
          row.lastDiff === null ? (
            <FirstRunBaselineNote />
          ) : null}
          <MonitorActions
            monitorId={row.monitor.id}
            status={row.monitor.status}
            baselineRunId={row.monitor.baselineRunId}
            lastOkRunId={row.lastRun !== null && row.lastRun.status === "ok" ? row.lastRun.id : null}
            latestDiffId={row.lastDiff?.id ?? null}
          />
        </li>
      ))}
    </ul>
  );
}
