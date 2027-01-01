// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LatestDiff, type DiffPanelSpec } from "@/components/LatestDiff";
import { RunHistory } from "@/components/RunHistory";
import { DiffImage } from "@/components/DiffImage";
import type { HistoryRow } from "@/db/queries";

// Monitor detail pieces (BUILD_PLAN T25): the diff trio with statuses for
// missing pieces, the run table, and the expiring-URL-only guarantee (SEC-03
// continuation: rendered markup contains ONLY minted /api/storage/ URLs).

function panel(label: string, url: string | null, note: string): DiffPanelSpec {
  return { label, url, missingNote: note };
}

const trio: [DiffPanelSpec, DiffPanelSpec, DiffPanelSpec] = [
  panel("Baseline", "/api/storage/shots/a/b.png?exp=1&sig=x", "no baseline"),
  panel("Current", "/api/storage/shots/a/c.png?exp=1&sig=x", "no current"),
  panel("Diff overlay", "/api/storage/diffs/d.png?exp=1&sig=x", "no overlay"),
];

beforeEach(() => cleanup());
afterEach(() => cleanup());

describe("LatestDiff", () => {
  it("renders the trio with expiring URLs, ratio badge, and plain-text vision summary", () => {
    const { container } = render(
      <LatestDiff
        runStatus="ok"
        runStartedAt="2027-03-01T03:00:00.000Z"
        ratio={3.2}
        thresholdPct={2}
        errorMessage={null}
        visionStatus="pixel_only"
        visionMd="region at top-center (412x96): 8,102 changed px"
        panels={trio}
      />,
    );
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(3);
    for (const img of images) {
      const src = img.getAttribute("src") ?? "";
      expect(src.startsWith("/api/storage/")).toBe(true);
      expect(src).not.toContain("blob.vercel-storage.com");
    }
    expect(container.textContent).toContain("3.20% changed (threshold 2%)");
    // vision text is a plain text node (no HTML injection possible)
    expect(container.textContent).toContain("region at top-center (412x96): 8,102 changed px");
    const vision = container.querySelector(".whitespace-pre-wrap");
    expect(vision?.querySelector("*")).toBeNull(); // no child elements — text only
  });

  it("never-run monitor renders the explainer and no images", () => {
    render(
      <LatestDiff
        runStatus={null}
        runStartedAt={null}
        ratio={null}
        thresholdPct={2}
        errorMessage={null}
        visionStatus={null}
        visionMd={null}
        panels={trio}
      />,
    );
    expect(screen.getByText("No runs yet")).toBeDefined();
    expect(document.querySelectorAll("img")).toHaveLength(0);
  });

  it("first-run-as-baseline: ratio null + ok run → baseline note, missing overlay panel", () => {
    const { container } = render(
      <LatestDiff
        runStatus="ok"
        runStartedAt="2027-03-01T03:00:00.000Z"
        ratio={null}
        thresholdPct={2}
        errorMessage={null}
        visionStatus="skipped"
        visionMd={null}
        panels={[
          panel("Baseline", "/api/storage/shots/a/b.png?exp=1&sig=x", "no baseline"),
          panel("Current", "/api/storage/shots/a/c.png?exp=1&sig=x", "no current"),
          panel("Diff overlay", null, "Baseline captured — the next run will be compared against it."),
        ]}
      />,
    );
    expect(container.querySelectorAll("img")).toHaveLength(2); // baseline + current
    expect(container.textContent).toContain("Baseline captured — the next run will be compared against it.");
    expect(container.textContent).toContain("baseline run — no comparison yet");
  });

  it("failed run: status badge, capture-problem text, missing panels with statuses", () => {
    const { container } = render(
      <LatestDiff
        runStatus="timeout"
        runStartedAt="2027-03-01T05:00:00.000Z"
        ratio={null}
        thresholdPct={2}
        errorMessage="capture watchdog breached after 25s"
        visionStatus={null}
        visionMd={null}
        panels={[
          panel("Baseline", "/api/storage/shots/a/b.png?exp=1&sig=x", "no baseline"),
          panel("Current", null, "No screenshot captured — the latest run did not complete."),
          panel("Diff overlay", null, "No overlay — there is no pixel comparison for the latest run."),
        ]}
      />,
    );
    expect(container.querySelectorAll("img")).toHaveLength(1); // baseline only
    expect(container.textContent).toContain("run timeout");
    expect(container.textContent).toContain("Capture problem: capture watchdog breached after 25s");
    expect(container.textContent).toContain("No screenshot captured — the latest run did not complete.");
  });
});

describe("RunHistory", () => {
  const rows: HistoryRow[] = [
    {
      runId: "r-1",
      startedAt: new Date("2027-03-01T03:00:00.000Z"),
      runStatus: "ok",
      httpStatus: 200,
      diffRatio: 0,
      thresholdPct: 2,
      alertedAt: null,
    },
    {
      runId: "r-2",
      startedAt: new Date("2027-03-01T04:00:00.000Z"),
      runStatus: "ok",
      httpStatus: 200,
      diffRatio: 3.2,
      thresholdPct: 2,
      alertedAt: new Date("2027-03-01T04:00:05.000Z"),
    },
    {
      runId: "r-3",
      startedAt: new Date("2027-03-01T05:00:00.000Z"),
      runStatus: "timeout",
      httpStatus: null,
      diffRatio: null,
      thresholdPct: 2,
      alertedAt: null,
    },
  ];

  it("renders date · status · http · ratio · alert with proper table semantics", () => {
    const { container } = render(<RunHistory rows={rows} thresholdPct={2} />);
    expect(screen.getByRole("table")).toBeDefined();
    const headers = container.querySelectorAll("th[scope=\"col\"]");
    expect(headers).toHaveLength(5);
    const text = container.textContent ?? "";
    expect(text).toContain("ok");
    expect(text).toContain("timeout");
    expect(text).toContain("3.20%");
    expect(text).toContain("alerted");
    // failing ratio highlighted, ok ratio not
    expect(container.innerHTML).toContain("text-red-700");
    // null http renders as an em dash
    expect(text).toContain("—");
  });

  it("empty history renders the explainer", () => {
    render(<RunHistory rows={[]} thresholdPct={2} />);
    expect(screen.getByText(/No runs recorded yet/)).toBeDefined();
  });
});

describe("DiffImage", () => {
  it("renders the minted URL with the generic failure alt text (DEV-23)", () => {
    render(<DiffImage src="/api/storage/shots/a/b.png?exp=1&sig=x" label="Baseline" />);
    const img = document.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/api/storage/shots/a/b.png?exp=1&sig=x");
    expect(img?.getAttribute("alt")).toBe("Baseline — image unavailable");
  });
});
