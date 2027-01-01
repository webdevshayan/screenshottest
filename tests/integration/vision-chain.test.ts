import { describe, expect, it } from "vitest";
import { decodePngSafe, encodePng } from "@/lib/imaging/png";
import { normalizePair } from "@/lib/imaging/normalize";
import { diffNormalizedPair } from "@/lib/diff/pixel";
import { buildRegionReport } from "@/lib/diff/regions";
import { describeBestEffort, defaultVisionProviders } from "@/lib/vision/chain";
import { clampSummary, renderPixelOnlySummary } from "@/lib/vision/pixel-only";
import { VISION_SUMMARY_MAX_CHARS, type VisionDiffInput, type VisionDiffResult, type VisionProvider } from "@/lib/vision/types";
import { BLUE, WHITE, blockPng, decodeOf } from "../fixtures/png/synth";

// Vision chain integration (TEST_PLAN §4.6, BUILD_PLAN T19): with ZERO
// configured keys the default chain is pixel-only with ZERO network (msw is
// listening with onUnhandledFrame:"error" — no handlers are registered in
// this file, so any stray request fails the test). Provider errors fall
// through; all-fail degrades to pixel-only with vision_status "error"; the
// chain never throws into the run pipeline.

function realVisionInput(): VisionDiffInput {
  const baselineImg = decodeOf(blockPng(640, 400, { x: 0, y: 0, w: 0, h: 0 }, BLUE));
  const currentImg = decodeOf(blockPng(640, 400, { x: 448, y: 64, w: 128, h: 64 }, BLUE));
  const pair = normalizePair(baselineImg, currentImg);
  const outcome = diffNormalizedPair(pair);
  const report = buildRegionReport(outcome.changedMask, pair.width, pair.height, 0);
  const overlay = decodePngSafe(encodePng({ width: pair.width, height: pair.height, data: outcome.overlayRgba }));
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

interface FakeBehavior {
  configured?: boolean;
  result?: VisionDiffResult | Error;
}

function fakeProvider(
  id: VisionProvider["id"],
  behavior: FakeBehavior,
): VisionProvider & { describeCalls: number; lastSignal: AbortSignal | null } {
  const state = { describeCalls: 0, lastSignal: null as AbortSignal | null };
  return {
    id,
    isConfigured: () => behavior.configured ?? true,
    describeDiff: async (input, signal) => {
      state.describeCalls += 1;
      state.lastSignal = signal;
      const result = behavior.result;
      if (result instanceof Error) {
        throw result;
      }
      return result ?? { providerId: id, summary: `${id} summary`, status: "ok" };
    },
    get describeCalls() {
      return state.describeCalls;
    },
    get lastSignal() {
      return state.lastSignal;
    },
  };
}

const remoteOk = (id: VisionProvider["id"], summary = `${id} saw the change`): FakeBehavior => ({
  result: { providerId: id, summary, status: "ok" },
});

describe("chain with zero configured keys → deterministic pixel-only, no network", () => {
  it("default chain returns the pixel-only outcome (msw strict: any request would fail this test)", async () => {
    const input = realVisionInput();
    const outcome = await describeBestEffort(input);
    expect(outcome.providerId).toBe("pixel-only");
    expect(outcome.status).toBe("ok");
    expect(outcome.visionStatus).toBe("pixel_only");
    expect(outcome.summary).toBe(renderPixelOnlySummary(input));
    expect(outcome.summary.length).toBeGreaterThan(0);
    expect(outcome.summary.length).toBeLessThanOrEqual(VISION_SUMMARY_MAX_CHARS);
  });

  it("pixel-only text renders the region table, ratio, threshold, and height delta", async () => {
    const input = realVisionInput();
    const outcome = await describeBestEffort(input);
    expect(outcome.summary).toContain("1 region changed");
    expect(outcome.summary).toContain(`region at top-right (${input.regions[0]!.w}x${input.regions[0]!.h})`);
    expect(outcome.summary).toMatch(/\d[\d,]* changed px/);
    expect(outcome.summary).toContain("% of pixels differ from the baseline (threshold 2%)");
  });

  it("pixel-only with no clusters reports a clean diff", async () => {
    const input = realVisionInput();
    const clean = await describeBestEffort({ ...input, regions: [], pixelRatio: 0 });
    expect(clean.summary).toContain("No visual changes detected");
    expect(clean.summary).toContain("0%");
  });

  it("page height delta appears when non-zero", async () => {
    const input = realVisionInput();
    const outcome = await describeBestEffort({ ...input, pageHeightChangedPx: 340 });
    expect(outcome.summary).toContain("page height changed by 340 px");
    const unchanged = await describeBestEffort({ ...input, pageHeightChangedPx: 0 });
    expect(unchanged.summary).not.toContain("page height changed");
  });
});

describe("chain ordering — first ok wins, errors fall through", () => {
  it("first configured provider ok → later providers never called", async () => {
    const input = realVisionInput();
    const first = fakeProvider("openai", remoteOk("openai"));
    const second = fakeProvider("openrouter", remoteOk("openrouter"));
    const outcome = await describeBestEffort(input, { providers: [first, second] });
    expect(outcome.providerId).toBe("openai");
    expect(outcome.visionStatus).toBe("ok");
    expect(outcome.summary).toBe("openai saw the change");
    expect(second.describeCalls).toBe(0);
  });

  it("throwing provider → next provider; error-status provider → next provider", async () => {
    const input = realVisionInput();
    const throws = fakeProvider("openai", { result: new Error("boom") });
    const errorStatus = fakeProvider("openrouter", {
      result: { providerId: "openrouter", summary: "", status: "error" },
    });
    const gemini = fakeProvider("gemini", remoteOk("gemini"));
    const outcome = await describeBestEffort(input, { providers: [throws, errorStatus, gemini] });
    expect(outcome.providerId).toBe("gemini");
    expect(outcome.visionStatus).toBe("ok");
    expect(throws.describeCalls).toBe(1);
    expect(errorStatus.describeCalls).toBe(1);
    expect(gemini.describeCalls).toBe(1);
  });

  it("all remote providers fail → pixel-only text with vision_status error", async () => {
    const input = realVisionInput();
    const providers = [
      fakeProvider("openai", { result: new Error("401") }),
      fakeProvider("openrouter", { result: { providerId: "openrouter", summary: "x", status: "unavailable" } }),
      fakeProvider("gemini", { result: new Error("timeout") }),
    ];
    const outcome = await describeBestEffort(input, { providers });
    expect(outcome.providerId).toBe("pixel-only");
    expect(outcome.status).toBe("ok");
    expect(outcome.visionStatus).toBe("error");
    expect(outcome.summary).toBe(renderPixelOnlySummary(input));
    for (const p of providers) {
      expect(p.describeCalls).toBe(1);
    }
  });

  it("an ok result with an EMPTY summary is treated as a failure (next provider wins)", async () => {
    const input = realVisionInput();
    const empty = fakeProvider("openai", { result: { providerId: "openai", summary: "", status: "ok" } });
    const openrouter = fakeProvider("openrouter", remoteOk("openrouter"));
    const outcome = await describeBestEffort(input, { providers: [empty, openrouter] });
    expect(outcome.providerId).toBe("openrouter");
    expect(outcome.visionStatus).toBe("ok");
  });
});

describe("configuration gate", () => {
  it("unconfigured providers are skipped without a call", async () => {
    const input = realVisionInput();
    const unconfigured = fakeProvider("openai", { configured: false, result: new Error("must not be called") });
    const openrouter = fakeProvider("openrouter", remoteOk("openrouter"));
    const outcome = await describeBestEffort(input, { providers: [unconfigured, openrouter] });
    expect(unconfigured.describeCalls).toBe(0);
    expect(outcome.providerId).toBe("openrouter");
  });

  it("every provider unconfigured → pixel-only with vision_status pixel_only (no remote attempted)", async () => {
    const input = realVisionInput();
    const providers = [
      fakeProvider("openai", { configured: false }),
      fakeProvider("openrouter", { configured: false }),
      fakeProvider("gemini", { configured: false }),
    ];
    const outcome = await describeBestEffort(input, { providers });
    expect(outcome.providerId).toBe("pixel-only");
    expect(outcome.visionStatus).toBe("pixel_only");
  });
});

describe("hardening (D5 — vision never throws into the pipeline)", () => {
  it("chain passes the caller signal through to providers", async () => {
    const input = realVisionInput();
    const controller = new AbortController();
    const provider = fakeProvider("openai", remoteOk("openai"));
    await describeBestEffort(input, { providers: [provider], signal: controller.signal });
    expect(provider.lastSignal).toBe(controller.signal);
  });

  it("rejecting providers + fallback still resolve to a usable outcome", async () => {
    const input = realVisionInput();
    const rejecting = fakeProvider("openai", { result: new Error("network down") });
    const outcome = await describeBestEffort(input, { providers: [rejecting] });
    expect(outcome.visionStatus).toBe("error");
    expect(outcome.status).toBe("ok");
    expect(outcome.summary.length).toBeGreaterThan(0);
  });

  it("the default provider list is non-empty and self-sufficient", async () => {
    const providers = defaultVisionProviders();
    expect(providers.length).toBeGreaterThan(0);
    expect(providers.every((p) => p.isConfigured())).toBe(true);
  });
});

describe("summary cap (≤2000 chars)", () => {
  it("clampSummary truncates with an explicit marker and never exceeds the cap", () => {
    const long = "x".repeat(3000);
    const clamped = clampSummary(long);
    expect(clamped.length).toBe(VISION_SUMMARY_MAX_CHARS);
    expect(clamped.endsWith("… [truncated]")).toBe(true);
    expect(clampSummary("short")).toBe("short");
  });
});
