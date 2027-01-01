import { decodePngSafe, encodePng } from "@/lib/imaging/png";
import { normalizePair } from "@/lib/imaging/normalize";
import { diffNormalizedPair } from "@/lib/diff/pixel";
import { buildRegionReport } from "@/lib/diff/regions";
import type { VisionDiffInput } from "@/lib/vision/types";
import { BLUE, blockPng, decodeOf } from "../png/synth";

// Real-pipeline VisionDiffInput fixture (TEST_PLAN §6): synthetic PNGs →
// normalize → pixelmatch → region report → the downscaled trio of images the
// remote providers receive. Shared by the vision-chain and vision-providers
// suites.

export function buildVisionInput(): VisionDiffInput {
  const baselineImg = decodeOf(blockPng(640, 400, { x: 0, y: 0, w: 0, h: 0 }, BLUE));
  const currentImg = decodeOf(blockPng(640, 400, { x: 448, y: 64, w: 128, h: 64 }, BLUE));
  const pair = normalizePair(baselineImg, currentImg);
  const outcome = diffNormalizedPair(pair);
  const report = buildRegionReport(outcome.changedMask, pair.width, pair.height, 0);
  const overlay = decodePngSafe(
    encodePng({ width: pair.width, height: pair.height, data: outcome.overlayRgba }),
  );
  if (overlay === null || report.clusters.length === 0) {
    throw new Error("fixture: expected a decodable overlay and at least one region");
  }
  return {
    baseline: encodePng({ width: pair.width, height: pair.height, data: pair.baseline }),
    current: encodePng({ width: pair.width, height: pair.height, data: pair.current }),
    overlay: encodePng({ width: overlay.width, height: overlay.height, data: overlay.data }),
    regions: report.clusters,
    thresholdPct: 2,
    pixelRatio: outcome.ratio,
    pageHeightChangedPx: pair.pageHeightChangedPx,
  };
}
