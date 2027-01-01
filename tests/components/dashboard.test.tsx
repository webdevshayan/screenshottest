// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

import { MonitorList, type DashboardRow } from "@/components/MonitorList";
import { afterAllCleanup, getTestDb, seedMonitorChain, seedUsers } from "../helpers/db";
import type { DashboardRowData } from "@/db/queries";

// Dashboard suite: empty + populated states, and the foreign-row guarantee —
// rows are assembled via the SAME owner-scoped query the page uses
// (getDashboardRows), so user B's monitor can never be rendered for A.

function toRow({ monitor, lastRun, lastDiff }: DashboardRowData): DashboardRow {
  return {
    monitor: {
      id: monitor.id,
      name: monitor.name,
      url: monitor.url,
      viewportW: monitor.viewportW,
      viewportH: monitor.viewportH,
      scheduleCron: monitor.scheduleCron,
      thresholdPct: monitor.thresholdPct,
      status: monitor.status,
      baselineRunId: monitor.baselineRunId,
    },
    lastRun:
      lastRun === null
        ? null
        : {
            id: lastRun.id,
            status: lastRun.status,
            startedAt: lastRun.startedAt.toISOString(),
            screenshotKey: lastRun.screenshotKey,
            errorMessage: lastRun.errorMessage,
          },
    lastDiff:
      lastDiff === null ? null : { id: lastDiff.id, diffPixelRatio: lastDiff.diffPixelRatio },
  };
}

describe("dashboard — MonitorList", () => {
  beforeEach(async () => {
    cleanup();
    await getTestDb();
  });
  afterAll(() => afterAllCleanup());

  it("empty state explains the next cron pass", () => {
    render(<MonitorList rows={[]} />);
    expect(screen.getByText("No monitors yet")).toBeDefined();
    const copy = screen.getByText(/twice daily at 03:00 and 15:00 UTC/);
    expect(copy).toBeDefined();
    expect(screen.getByText(/first capture becomes/)).toBeDefined();
  });

  it("populated state renders monitor rows with badges and metadata", () => {
    const row: DashboardRow = {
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
      lastRun: { id: "r-1", status: "ok", startedAt: "2027-01-01T03:00:05.000Z", screenshotKey: "shots/m-1/r-1.png", errorMessage: null },
      lastDiff: { id: "d-1", diffPixelRatio: 0 },
    };
    const { container } = render(<MonitorList rows={[row]} />);
    expect(screen.getByText("Marketing Site")).toBeDefined();
    expect(screen.getByText("https://example.com")).toBeDefined();
    // JSX renders these as split text nodes — assert on the whole text
    const text = container.textContent ?? "";
    expect(text).toContain("viewport 1280×720");
    expect(text).toContain("schedule 0 3 * * *");
    expect(text).toContain("threshold 2%");
    expect(text).toContain("last run: ok");
    expect(text).toContain("0.00% changed");
    expect(screen.getByRole("button", { name: /Run now/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Set baseline/ })).toBeDefined();
  });

  it("foreign-user rows never render: assembly is owner-scoped in the SQL", async () => {
    const { db } = await getTestDb();
    const { userA, userB } = await seedUsers(db);
    await seedMonitorChain(db, userA.id, { name: "A-only Monitor", url: "https://a-only.example.com" });
    await seedMonitorChain(db, userB.id, { name: "B-secret Monitor", url: "https://b-secret.example.com" });

    const { getDashboardRows } = await import("@/db/queries");
    const rowsForA = await getDashboardRows(db, userA.id);
    const rowsForB = await getDashboardRows(db, userB.id);

    expect(rowsForA).toHaveLength(1);
    expect(rowsForA[0]?.monitor.name).toBe("A-only Monitor");
    expect(rowsForB).toHaveLength(1);
    expect(rowsForB[0]?.monitor.name).toBe("B-secret Monitor");

    cleanup();
    render(<MonitorList rows={rowsForA.map(toRow)} />);
    expect(screen.getByText("A-only Monitor")).toBeDefined();
    expect(document.body.textContent).not.toContain("B-secret Monitor");
    expect(document.body.textContent).not.toContain("b-secret.example.com");
  });

  it("failed last run still renders with its badge and no ratio", () => {
    const row: DashboardRow = {
      monitor: {
        id: "m-2",
        name: "Flaky Site",
        url: "https://flaky.example.com",
        viewportW: 375,
        viewportH: 812,
        scheduleCron: "0 */6 * * *",
        thresholdPct: 5,
        status: "paused",
        baselineRunId: null,
      },
      lastRun: { id: "r-2", status: "timeout", startedAt: "2027-01-01T15:00:10.000Z", screenshotKey: null, errorMessage: "watchdog breach" },
      lastDiff: null,
    };
    const { container } = render(<MonitorList rows={[row]} />);
    const text = container.textContent ?? "";
    expect(text).toContain("last run: timeout");
    expect(screen.getByText("paused")).toBeDefined();
    expect(text).not.toContain("% changed");
    // baseline pin disabled (no ok run), share disabled (no diff)
    expect((screen.getByRole("button", { name: /Set baseline/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Share/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
