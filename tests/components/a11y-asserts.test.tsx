// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { HttpResponse, http } from "msw";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { server } from "../helpers/msw-server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

import { LoginForm } from "@/components/LoginForm";
import { AddMonitorForm } from "@/components/AddMonitorForm";
import { MonitorActions } from "@/components/MonitorActions";
import { TrendChart } from "@/components/TrendChart";
import { RunHistory } from "@/components/RunHistory";
import { DiffImage } from "@/components/DiffImage";
import type { HistoryPointView } from "@/lib/history-view";
import type { HistoryRow } from "@/db/queries";

// T30 accessibility pass — hand-rolled assertions (no new dep): roles,
// labels, aria-invalid/aria-describedby error wiring, table th[scope],
// chart text alternative + reduced-motion-gated entry, skip link + main
// landmarks, focus-visible baseline. The measured-contrast matrix for the
// token pairs is recorded in docs BUILDER DEVIATIONS (DEV-28).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function trendPoint(runId: string, ratio: number | null): HistoryPointView {
  return { runId, startedAt: "2027-03-01T03:00:00.000Z", diffRatio: ratio, thresholdPct: 2, runStatus: ratio === null ? "failed" : "ok" };
}

function historyRow(runId: string, diffRatio: number | null): HistoryRow {
  return {
    runId,
    startedAt: new Date("2027-03-01T03:00:00.000Z"),
    runStatus: diffRatio === null ? "failed" : "ok",
    httpStatus: diffRatio === null ? null : 200,
    diffRatio,
    thresholdPct: 2,
    alertedAt: null,
  };
}

beforeEach(() => cleanup());
afterEach(() => {
  cleanup();
  server.resetHandlers();
});

describe("LoginForm a11y", () => {
  it("password input has a programmatic label", () => {
    render(<LoginForm />);
    expect(screen.getByLabelText("Operator password")).toBeDefined();
  });

  it("error is announced and wired via aria-describedby + aria-invalid", async () => {
    server.use(
      http.post("*/api/auth/login", () =>
        HttpResponse.json(
          { error: { code: "unauthorized", message: "invalid credentials" } },
          { status: 401 },
        ),
      ),
    );
    render(<LoginForm />);
    const input = screen.getByLabelText("Operator password") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "wrong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const error = await screen.findByRole("alert");
    expect(error.getAttribute("id")).toBe("password-error");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("password-error");
  });
});

describe("AddMonitorForm a11y", () => {
  it("every field has a programmatic label", () => {
    render(<AddMonitorForm />);
    expect(screen.getByLabelText("Site URL")).toBeDefined();
    expect(screen.getByLabelText(/Name \(optional/)).toBeDefined();
    expect(screen.getByLabelText("Viewport")).toBeDefined();
    expect(screen.getByLabelText("Schedule")).toBeDefined();
    expect(screen.getByLabelText(/^Alert threshold:/)).toBeDefined();
  });

  it("zod field errors are announced and wired via aria-describedby", () => {
    render(<AddMonitorForm />);
    const form = document.querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    const urlError = screen.getByRole("alert");
    expect(urlError.getAttribute("id")).toBe("monitor-url-error");
    const urlInput = screen.getByLabelText("Site URL") as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid")).toBe("true");
    expect(urlInput.getAttribute("aria-describedby")).toBe("monitor-url-error");
  });

  it("advanced cron input references its helper text", () => {
    render(<AddMonitorForm />);
    fireEvent.change(screen.getByLabelText("Schedule"), { target: { value: "advanced" } });
    const cron = screen.getByLabelText("Custom cron expression") as HTMLInputElement;
    expect(cron.getAttribute("aria-describedby")).toBe("monitor-cron-help");
    expect(document.getElementById("monitor-cron-help")).not.toBeNull();
  });

  it("custom viewport inputs carry accessible names", () => {
    render(<AddMonitorForm />);
    fireEvent.change(screen.getByLabelText("Viewport"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Custom viewport width")).toBeDefined();
    expect(screen.getByLabelText("Custom viewport height")).toBeDefined();
  });
});

describe("MonitorActions a11y", () => {
  const props = {
    monitorId: "11111111-1111-4111-8111-111111111111",
    status: "active" as const,
    baselineRunId: null,
    lastOkRunId: "22222222-2222-4222-8222-222222222222",
    latestDiffId: null,
  };

  it("the action group is named and every button has an accessible name", () => {
    render(<MonitorActions {...props} />);
    expect(screen.getByLabelText(/Actions for monitor/)).toBeDefined();
    for (const name of [/Run now/, /Pause/, /Set baseline/, /Share/, /Delete/]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
  });

  it("disabled-unavailable actions explain themselves (title fallback)", () => {
    render(<MonitorActions {...props} />);
    const share = screen.getByRole("button", { name: /Share/ }) as HTMLButtonElement;
    expect(share.disabled).toBe(true);
    expect(share.getAttribute("title")).toMatch(/No diff yet/);
  });
});

describe("TrendChart a11y", () => {
  it("svg is a named img with the reduced-motion-gated entry class", () => {
    const { container } = render(<TrendChart points={[trendPoint("r1", 0.5)]} thresholdPct={2} />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("role")).toBe("img");
    expect((svg?.getAttribute("aria-label") ?? "").length).toBeGreaterThan(20);
    expect(svg?.getAttribute("class")).toContain("trend-enter");
  });

  it("figcaption gives a text alternative", () => {
    const { container } = render(<TrendChart points={[]} thresholdPct={2} />);
    expect(container.querySelector("figcaption")?.textContent).toMatch(/No measured diffs yet/);
  });

  it("server-HTML noscript fallback table has th[scope=col] and a caption", () => {
    const html = renderToString(
      <TrendChart points={[trendPoint("r1", 0.5), trendPoint("r2", null)]} thresholdPct={2} />,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const table = doc.querySelector("noscript table");
    expect(table).not.toBeNull();
    expect(table!.querySelectorAll("th[scope='col']")).toHaveLength(3);
    expect(table!.querySelector("caption")?.textContent).toMatch(/Trend data/);
  });
});

describe("RunHistory a11y", () => {
  it("every column header has scope=col; the table has a caption", () => {
    const { container } = render(
      <RunHistory rows={[historyRow("r1", 0.5), historyRow("r2", null)]} thresholdPct={2} />,
    );
    const headers = container.querySelectorAll("th");
    expect(headers.length).toBeGreaterThan(0);
    for (const th of headers) {
      expect(th.getAttribute("scope")).toBe("col");
    }
    expect(container.querySelector("caption")?.textContent).toMatch(/Run history/);
  });
});

describe("DiffImage a11y", () => {
  it("image alt text carries the panel label (failure text — DEV-23)", () => {
    const { container } = render(
      <DiffImage src="/api/storage/shots/a.png?exp=1&sig=x" label="Baseline" />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("alt")).toMatch(/Baseline — image unavailable/);
  });
});

describe("global a11y structure (static)", () => {
  it("globals.css pins a :focus-visible outline and gates the chart animation on reduced motion", () => {
    const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--color-neutral-900\)/);
    const gate = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    const enter = css.indexOf(".trend-enter");
    expect(gate).toBeGreaterThanOrEqual(0);
    // the ONLY animation rule lives inside the no-preference gate
    expect(enter).toBeGreaterThan(gate);
    expect(css.indexOf("animation:", gate)).toBeGreaterThan(gate);
    expect(css.slice(0, gate)).not.toMatch(/animation:/);
  });

  it("the layout renders a skip link targeting the main landmark", () => {
    const layout = readFileSync(path.join(root, "src/app/layout.tsx"), "utf8");
    expect(layout).toMatch(/href="#main"/);
    expect(layout).toMatch(/Skip to content/);
  });

  it("every page renders <main id='main'> (landmark + skip target)", () => {
    const pages = [
      "src/app/page.tsx",
      "src/app/pricing/page.tsx",
      "src/app/login/page.tsx",
      "src/app/dashboard/page.tsx",
      "src/app/m/[id]/page.tsx",
      "src/app/d/[slug]/page.tsx",
      "src/app/error.tsx",
      "src/app/not-found.tsx",
    ];
    for (const file of pages) {
      expect(readFileSync(path.join(root, file), "utf8"), file).toContain('<main id="main"');
    }
  });
});
