import { statusTone, Badge } from "@/components/ui/Badge";

// Empty and partial UX states (BUILD_PLAN T28): the dashed-panel primitive
// plus the three named variants the TEST_PLAN component matrix pins —
// never-run monitor, first-run-as-baseline explainer, capture-failure row,
// vision-unavailable note. All server components (no client JS).

export function EmptyState({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-neutral-300 bg-white p-6 text-center">
      <p className="text-sm font-medium">{title}</p>
      {children !== undefined ? (
        <p className="mx-auto mt-2 max-w-md text-sm text-neutral-600">{children}</p>
      ) : null}
    </div>
  );
}

/** Never-run monitor panel (monitor detail page). */
export function NeverRunState(): React.ReactElement {
  return (
    <EmptyState title="No runs yet">
      Run the monitor now or wait for the next scheduled pass — the first
      capture becomes the baseline and never alerts.
    </EmptyState>
  );
}

/** First-run-as-baseline explainer (dashboard row + detail page). */
export function FirstRunBaselineNote(): React.ReactElement {
  return (
    <p className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 px-3 py-2 text-xs text-neutral-700">
      Baseline captured — the next run will be compared against this capture.
      A first run never alerts.
    </p>
  );
}

/**
 * Capture-failure row: the latest run failed or timed out — what happened,
 * when, and the honest next step (the previous baseline stays pinned).
 */
export function CaptureFailureRow({
  status,
  reason,
  startedAt,
}: {
  status: "failed" | "timeout";
  reason: string | null;
  startedAt: string;
}): React.ReactElement {
  return (
    <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={statusTone(status)}>last run: {status}</Badge>
        <span>{startedAt}</span>
      </div>
      <p className="mt-1">
        {reason !== null && reason.length > 0
          ? `Capture problem: ${reason}`
          : "The capture did not complete. Your previous baseline is unchanged."}{" "}
        The previous baseline is unchanged; the next scheduled run retries.
      </p>
    </div>
  );
}

/**
 * Vision-unavailable note: the AI chain failed or no key is configured — the
 * deterministic pixel-region report is shown instead (D5: vision failure
 * never fails the run).
 */
export function VisionUnavailableNote({
  visionStatus,
}: {
  visionStatus: "ok" | "pixel_only" | "error" | "skipped" | null;
}): React.ReactElement | null {
  if (visionStatus !== "error") {
    return null;
  }
  return (
    <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      AI vision unavailable for this diff — showing the deterministic
      pixel-region report instead.
    </p>
  );
}
