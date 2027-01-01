import { Badge } from "@/components/ui/Badge";
import { DiffImage } from "@/components/DiffImage";
import { CaptureFailureRow, NeverRunState, VisionUnavailableNote } from "@/components/EmptyState";

// LatestDiff (ARCHITECTURE §3 <LatestDiff>, BUILD_PLAN T25): the baseline /
// current / overlay trio with per-piece status text for missing pieces, the
// ratio badge, and the vision summary as PLAIN TEXT (visionMd is untrusted —
// whitespace-pre-wrap text node only, invariant I7). The page passes minted
// expiring URLs; this component renders exactly what it is given.

export interface DiffPanelSpec {
  label: string;
  /** Minted expiring URL, or null when the piece does not exist. */
  url: string | null;
  /** Status text shown when the piece is missing. */
  missingNote: string;
}

export interface LatestDiffProps {
  /** Status of the run the diff belongs to (null = the monitor never ran). */
  runStatus: "ok" | "failed" | "timeout" | null;
  /** ISO start of the run (capture-failure row timestamp). */
  runStartedAt: string | null;
  /** null = baseline run or undecodable comparison. */
  ratio: number | null;
  thresholdPct: number;
  errorMessage: string | null;
  visionStatus: "ok" | "pixel_only" | "error" | "skipped" | null;
  visionMd: string | null;
  /** baseline | current | overlay panel specs, in render order. */
  panels: [DiffPanelSpec, DiffPanelSpec, DiffPanelSpec];
}

function ratioTone(ratio: number, thresholdPct: number): "ok" | "error" | "neutral" {
  if (ratio > thresholdPct) {
    return "error";
  }
  if (ratio === 0) {
    return "ok";
  }
  return "neutral";
}

export function LatestDiff(props: LatestDiffProps) {
  const { runStatus, runStartedAt, ratio, thresholdPct, errorMessage, visionStatus, visionMd, panels } = props;

  if (runStatus === null) {
    return <NeverRunState />;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Latest diff</span>
        {ratio !== null ? (
          <Badge tone={ratioTone(ratio, thresholdPct)}>
            {ratio.toFixed(2)}% changed (threshold {thresholdPct}%)
          </Badge>
        ) : runStatus === "ok" ? (
          <Badge tone="neutral">baseline run — no comparison yet</Badge>
        ) : (
          <Badge tone={runStatus === "timeout" ? "warn" : "error"}>run {runStatus}</Badge>
        )}
      </div>

      {runStatus !== "ok" ? (
        <CaptureFailureRow
          status={runStatus}
          reason={errorMessage}
          startedAt={runStartedAt ?? ""}
        />
      ) : null}

      <div className="flex flex-wrap gap-3">
        {panels.map((panel) =>
          panel.url !== null ? (
            <DiffImage key={panel.label} src={panel.url} label={panel.label} />
          ) : (
            <figure key={panel.label} className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex h-48 items-center justify-center rounded border border-dashed border-neutral-300 bg-neutral-100 p-3 text-center">
                <span className="text-xs text-neutral-600">{panel.missingNote}</span>
              </div>
              <figcaption className="text-xs text-neutral-600">{panel.label}</figcaption>
            </figure>
          ),
        )}
      </div>

      <VisionUnavailableNote visionStatus={visionStatus} />

      {visionMd !== null && visionMd.length > 0 ? (
        <div>
          <p className="text-xs font-semibold text-neutral-700">
            Vision summary
            {visionStatus === "error" ? " (deterministic pixel report)" : null}
            {visionStatus === "pixel_only" ? " (pixel-only report)" : null}
          </p>
          {/* PLAIN TEXT ONLY — never parsed as HTML/markdown (invariant I7) */}
          <p className="mt-1 whitespace-pre-wrap rounded border border-neutral-200 bg-white p-3 text-xs text-neutral-800">
            {visionMd}
          </p>
        </div>
      ) : null}
    </div>
  );
}
