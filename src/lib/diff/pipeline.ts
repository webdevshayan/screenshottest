import type { Db } from "@/db";
import { insertDiff, pickBaseline, type Diff, type Monitor, type Run } from "@/db/queries";
import { newId } from "@/db/uuid";
import { downscaleImage } from "@/lib/imaging/ops";
import { decodePngSafe, encodePng, type RawImage } from "@/lib/imaging/png";
import { normalizePair } from "@/lib/imaging/normalize";
import type { Storage } from "@/lib/storage";
import { describeBestEffort, type VisionStatus } from "@/lib/vision/chain";
import type { VisionProvider } from "@/lib/vision/types";
import { diffNormalizedPair, isAlertable } from "./pixel";
import { buildRegionReport } from "./regions";

// Diff pipeline (BUILD_PLAN T21, ARCH §4.1 diff steps): a COMPLETED ok run →
// diff row. Baseline policy (pickBaseline): pinned run → newest ok run →
// none. No baseline → THIS run becomes the baseline (ratio null, never
// alerts); a missing or undecodable baseline → ratio null + vision skipped;
// otherwise full diff (normalize → pixelmatch → overlay → region report) +
// vision chain on the downscaled trio → insert the diffs row with every
// field. Vision failure NEVER fails the run (D5). The pipeline itself never
// throws into the cron loop — the loop already recorded the ok run row, so a
// throw here would attempt a duplicate insert; failures surface as
// { ok: false, reason } and the run row stays "ok" (diff-less).

export interface DiffPipelineOptions {
  db: Db;
  storage: Storage;
  monitor: Monitor;
  /** The completed capture run (status "ok", row already inserted). */
  run: Run;
  /** Provider chain override (tests); default `defaultVisionProviders()`. */
  providers?: VisionProvider[];
}

export type DiffPipelineResult =
  | {
      ok: true;
      diff: Diff;
      /** null on baseline/undecodable paths (DATA_MODEL §2 semantics). */
      ratio: number | null;
      /** ratio > threshold STRICTLY (equal never alerts; null never alerts). */
      alertable: boolean;
      visionStatus: VisionStatus;
    }
  | { ok: false; reason: string };

export async function runDiffPipeline(options: DiffPipelineOptions): Promise<DiffPipelineResult> {
  const { db, storage, monitor, run } = options;
  if (run.status !== "ok" || run.monitorId !== monitor.id) {
    return { ok: false, reason: "diff pipeline: run is not a completed ok run of this monitor" };
  }
  const screenshotKey = run.screenshotKey;
  if (screenshotKey === null) {
    return { ok: false, reason: "diff pipeline: ok run has no screenshot key" };
  }
  const diffId = newId();

  try {
    const baseline = await pickBaseline(db, monitor.userId, monitor.id, {
      pinnedRunId: monitor.baselineRunId,
      excludeRunId: run.id,
    });

    // First run of the monitor → THIS run is the baseline (ARCH §4.1,
    // DATA_MODEL §7): ratio null, no overlay, vision skipped, never alerts.
    if (baseline !== null && baseline.screenshotKey === null) {
      // defensive: an ok run without bytes cannot be compared either
      return baselineOnlyResult(db, diffId, run, baseline.id, baseline.screenshotKey);
    }
    if (baseline === null) {
      return baselineOnlyResult(db, diffId, run, run.id, screenshotKey);
    }

    const baselineKey = baseline.screenshotKey;
    if (baselineKey === null) {
      return baselineOnlyResult(db, diffId, run, baseline.id, null);
    }

    const [baselineObject, currentObject] = await Promise.all([
      storage.get(baselineKey),
      storage.get(screenshotKey),
    ]);
    const baselineImage =
      baselineObject !== null ? decodePngSafe(baselineObject.bytes) : null;
    const currentImage = currentObject !== null ? decodePngSafe(currentObject.bytes) : null;

    // Missing or undecodable baseline/current → ratio null + vision skipped.
    if (baselineImage === null || currentImage === null) {
      return baselineOnlyResult(db, diffId, run, baseline.id, baselineKey);
    }

    // Full diff: normalize (white-pad) → pixelmatch → overlay + region report.
    const pair = normalizePair(baselineImage, currentImage);
    const outcome = diffNormalizedPair(pair);
    const report = buildRegionReport(
      outcome.changedMask,
      pair.width,
      pair.height,
      pair.pageHeightChangedPx,
    );

    const diffImageKey = `diffs/${diffId}.png`;
    await storage.put(diffImageKey, encodePng({ width: pair.width, height: pair.height, data: outcome.overlayRgba }), "image/png");

    // Vision chain on the DOWNSCALED trio (≤1024 px long edge) + region table.
    const vision = await describeBestEffort(
      {
        baseline: downscaledPng({ width: pair.width, height: pair.height, data: pair.baseline }),
        current: downscaledPng({ width: pair.width, height: pair.height, data: pair.current }),
        overlay: downscaledPng({ width: pair.width, height: pair.height, data: outcome.overlayRgba }),
        regions: report.clusters,
        thresholdPct: monitor.thresholdPct,
        pixelRatio: outcome.ratio,
        pageHeightChangedPx: pair.pageHeightChangedPx,
      },
      options.providers !== undefined ? { providers: options.providers } : {},
    );

    const diff = await insertDiff(db, {
      id: diffId,
      runId: run.id,
      baselineRunId: baseline.id,
      baselineScreenshotKey: baselineKey,
      diffPixelRatio: outcome.ratio,
      diffImageKey,
      visionStatus: vision.visionStatus,
      visionProvider: vision.providerId,
      visionMd: vision.summary,
      regionReportJson: report,
    });
    return {
      ok: true,
      diff,
      ratio: outcome.ratio,
      alertable: isAlertable(outcome.ratio, monitor.thresholdPct),
      visionStatus: vision.visionStatus,
    };
  } catch (error) {
    return { ok: false, reason: `diff pipeline: ${(error as Error).message}` };
  }
}

/** Baseline / undecodable outcome: one diff row, ratio null, vision skipped. */
async function baselineOnlyResult(
  db: Db,
  diffId: string,
  run: Run,
  baselineRunId: string,
  baselineScreenshotKey: string | null,
): Promise<DiffPipelineResult> {
  // baselineScreenshotKey is NOT NULL in the schema; when no baseline bytes
  // exist the run's own screenshot key stands in (the run IS the baseline).
  const key = baselineScreenshotKey ?? run.screenshotKey;
  if (key === null) {
    throw new Error("baseline path requires a screenshot key");
  }
  const diff = await insertDiff(db, {
    id: diffId,
    runId: run.id,
    baselineRunId,
    baselineScreenshotKey: key,
    diffPixelRatio: null,
    diffImageKey: null,
    visionStatus: "skipped",
    visionProvider: null,
    visionMd: null,
    regionReportJson: null,
  });
  return { ok: true, diff, ratio: null, alertable: false, visionStatus: "skipped" };
}

/** Encode an RGBA buffer as the downscaled PNG the vision providers receive. */
function downscaledPng(image: RawImage): Uint8Array {
  return encodePng(downscaleImage(image));
}
