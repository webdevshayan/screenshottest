// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// MonitorList mounts the MonitorActions island → next/navigation must be mocked
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

import {
  CaptureFailureRow,
  FirstRunBaselineNote,
  NeverRunState,
  VisionUnavailableNote,
} from "@/components/EmptyState";
import { MonitorList, type DashboardRow } from "@/components/MonitorList";
import { LatestDiff } from "@/components/LatestDiff";

// Empty and partial UX states (BUILD_PLAN T28, TEST_PLAN §3): never-run
// monitor, first-run-as-baseline explainer, capture-failure row,
// vision-unavailable note — on the primitives AND through the list/detail
// components that mount them.

beforeEach(() => cleanup());
afterEach(() => cleanup());

describe("EmptyState variants", () => {
  it("never-run monitor explains the first capture becomes the baseline", () => {
    render(<NeverRunState />);
    expect(screen.getByText("No runs yet")).toBeDefined();
    expect(screen.getByText(/first capture becomes the baseline and never alerts/)).toBeDefined();
  });

  it("first-run-as-baseline explainer states the exact contract", () => {
    const { container } = render(<FirstRunBaselineNote />);
    expect(container.textContent).toContain("Baseline captured — the next run will be compared against this capture.");
    expect(container.textContent).toContain("A first run never alerts.");
  });

  it("capture-failure row: status badge, reason, honest next step", () => {
    render(
      <CaptureFailureRow
        status="timeout"
        reason="capture watchdog breached after 25s"
        startedAt="2027-03-01T03:00:00.000Z"
      />,
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("last run: timeout");
    expect(text).toContain("2027-03-01T03:00:00.000Z");
    expect(text).toContain("Capture problem: capture watchdog breached after 25s");
    expect(text).toContain("The previous baseline is unchanged");
  });

  it("capture-failure row without a reason falls back to the generic line", () => {
    render(<CaptureFailureRow status="failed" reason={null} startedAt="2027-03-01T03:00:00.000Z" />);
    expect(document.body.textContent).toContain("The capture did not complete.");
  });

  it("vision-unavailable note renders ONLY for visionStatus 'error'", () => {
    const { container } = render(<VisionUnavailableNote visionStatus="error" />);
    expect(container.textContent).toContain("AI vision unavailable");
    expect(container.textContent).toContain("deterministic pixel-region report");

    cleanup();
    const { container: okContainer } = render(<VisionUnavailableNote visionStatus="ok" />);
    expect(okContainer.textContent).not.toContain("AI vision unavailable");
    cleanup();
    const { container: noneContainer } = render(<VisionUnavailableNote visionStatus={null} />);
    expect(noneContainer.textContent).not.toContain("AI vision unavailable");
  });
});

describe("partial states through MonitorList (dashboard rows)", () => {
  const base: DashboardRow = {
    monitor: {
      id: "m-1",
      name: "Marketing Site",
      url: "https://example.com",
      viewportW: 1280,
      viewportH: 720,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
      status: "active",
      baselineRunId: null,
    },
    lastRun: null,
    lastDiff: null,
  };

  it("ok run with no diff yet → first-run-as-baseline explainer under the row", () => {
    const { container } = render(
      <MonitorList
        rows={[{ ...base, lastRun: { id: "r-1", status: "ok", startedAt: "2027-03-01T03:00:00.000Z", screenshotKey: "shots/m-1/r-1.png", errorMessage: null }, lastDiff: null }]}
      />,
    );
    expect(container.textContent).toContain("Baseline captured — the next run will be compared");
  });

  it("failed latest run → capture-failure row with the recorded reason", () => {
    const { container } = render(
      <MonitorList
        rows={[
          {
            ...base,
            lastRun: {
              id: "r-2",
              status: "failed",
              startedAt: "2027-03-01T04:00:00.000Z",
              screenshotKey: null,
              errorMessage: "net::ERR_NAME_NOT_RESOLVED",
            },
            lastDiff: null,
          },
        ]}
      />,
    );
    expect(container.textContent).toContain("Capture problem: net::ERR_NAME_NOT_RESOLVED");
    expect(container.textContent).toContain("The previous baseline is unchanged");
  });

  it("never-run row keeps the muted badge and neither partial note", () => {
    const { container } = render(<MonitorList rows={[base]} />);
    expect(container.textContent).toContain("never run");
    expect(container.textContent).not.toContain("Baseline captured");
    expect(container.textContent).not.toContain("Capture problem");
  });
});

describe("partial states through LatestDiff (detail page)", () => {
  const trio = [
    { label: "Baseline", url: "/api/storage/shots/a/b.png?exp=1&sig=x", missingNote: "no baseline" },
    { label: "Current", url: "/api/storage/shots/a/c.png?exp=1&sig=x", missingNote: "no current" },
    { label: "Diff overlay", url: "/api/storage/diffs/d.png?exp=1&sig=x", missingNote: "no overlay" },
  ] as const;

  it("vision-unavailable note mounts when the chain degraded", () => {
    const { container } = render(
      <LatestDiff
        runStatus="ok"
        runStartedAt="2027-03-01T03:00:00.000Z"
        ratio={0}
        thresholdPct={2}
        errorMessage={null}
        visionStatus="error"
        visionMd="region at top-left (64x64): 4,096 changed px"
        panels={trio as unknown as [typeof trio[0], typeof trio[1], typeof trio[2]]}
      />,
    );
    expect(container.textContent).toContain("AI vision unavailable");
    expect(container.textContent).toContain("deterministic pixel report");
  });

  it("never-run detail panel uses the EmptyState explainer", () => {
    render(
      <LatestDiff
        runStatus={null}
        runStartedAt={null}
        ratio={null}
        thresholdPct={2}
        errorMessage={null}
        visionStatus={null}
        visionMd={null}
        panels={trio as unknown as [typeof trio[0], typeof trio[1], typeof trio[2]]}
      />,
    );
    expect(screen.getByText("No runs yet")).toBeDefined();
  });
});
