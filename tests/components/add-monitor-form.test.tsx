// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { server } from "../helpers/msw-server";
import { http, HttpResponse } from "msw";

const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: refreshMock }),
}));

import { AddMonitorForm } from "@/components/AddMonitorForm";

afterEach(() => {
  cleanup();
  refreshMock.mockClear();
  server.resetHandlers();
});

const LABELS = {
  url: "Site URL",
  name: /Name \(optional/,
  viewport: "Viewport",
  schedule: "Schedule",
  threshold: /Alert threshold/,
};

function fill(url: string): void {
  fireEvent.change(screen.getByLabelText(LABELS.url), { target: { value: url } });
}

async function submit(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /Add monitor/ }));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: /Add monitor/ }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
}

describe("AddMonitorForm", () => {
  it("renders all fields with labels and default threshold 2", () => {
    render(<AddMonitorForm />);
    expect(screen.getByLabelText(LABELS.url)).toBeDefined();
    expect(screen.getByLabelText(LABELS.name)).toBeDefined();
    expect(screen.getByLabelText(LABELS.viewport)).toBeDefined();
    expect(screen.getByLabelText(LABELS.schedule)).toBeDefined();
    const threshold = screen.getByLabelText(LABELS.threshold) as HTMLInputElement;
    expect(threshold.value).toBe("2");
    expect(threshold.getAttribute("min")).toBe("0.1");
    expect(threshold.getAttribute("max")).toBe("100");
  });

  it("surfaces zod errors inline per field (no alert, no request)", async () => {
    // no msw handler registered: an accidental fetch would fail via onUnhandledFrame
    render(<AddMonitorForm />);
    fill("javascript:alert(1)");
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("http or https");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("shows the advanced cron input when selected and rejects a 6-field cron client-side", async () => {
    render(<AddMonitorForm />);
    fireEvent.change(screen.getByLabelText(LABELS.url), { target: { value: "https://example.com" } });
    fireEvent.change(screen.getByLabelText(LABELS.schedule), { target: { value: "advanced" } });
    const cronInput = screen.getByLabelText("Custom cron expression");
    fireEvent.change(cronInput, { target: { value: "0 3 * * * *" } });
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("restricted 5-field cron");
  });

  it("submits the exact payload: url, name default omitted, preset viewport, cron, threshold", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.post("*/api/monitors", async (req) => {
        bodies.push((await req.request.json()) as Record<string, unknown>);
        return HttpResponse.json(
          { monitor: { id: "m1", name: "example.com" } },
          { status: 201 },
        );
      }),
    );
    render(<AddMonitorForm />);
    fill("https://example.com");
    fireEvent.change(screen.getByLabelText(LABELS.viewport), { target: { value: "375x812" } });
    fireEvent.change(screen.getByLabelText(LABELS.schedule), { target: { value: "every-6-hours" } });
    await submit();
    expect(bodies).toHaveLength(1);
    const body = bodies[0] ?? {};
    expect(body["url"]).toBe("https://example.com");
    expect(body["viewportW"]).toBe(375);
    expect(body["viewportH"]).toBe(812);
    expect(body["scheduleCron"]).toBe("0 */6 * * *");
    expect(body["thresholdPct"]).toBe(2);
    // client-side schema applies the hostname default before POST
    expect(body["name"]).toBe("example.com");
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    // form reset after success
    expect((screen.getByLabelText(LABELS.url) as HTMLInputElement).value).toBe("");
  });

  it("sends a custom name and custom viewport when chosen", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.post("*/api/monitors", async (req) => {
        bodies.push((await req.request.json()) as Record<string, unknown>);
        return HttpResponse.json({ monitor: { id: "m2" } }, { status: 201 });
      }),
    );
    render(<AddMonitorForm />);
    fill("https://example.com");
    fireEvent.change(screen.getByLabelText(LABELS.name), { target: { value: "Docs site" } });
    fireEvent.change(screen.getByLabelText(LABELS.viewport), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Custom viewport width"), { target: { value: "1440" } });
    fireEvent.change(screen.getByLabelText("Custom viewport height"), { target: { value: "900" } });
    await submit();
    expect(bodies[0]?.["name"]).toBe("Docs site");
    expect(bodies[0]?.["viewportW"]).toBe(1440);
    expect(bodies[0]?.["viewportH"]).toBe(900);
  });

  it("shows the envelope message when the server rejects (e.g. SSRF)", async () => {
    server.use(
      http.post("*/api/monitors", () =>
        HttpResponse.json(
          { error: { code: "bad_request", message: "target rejected: target resolves to a private/reserved address" } },
          { status: 400 },
        ),
      ),
    );
    render(<AddMonitorForm />);
    fill("http://127.0.0.1:9/x");
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("private/reserved");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("shows a rate-limit friendly message on 429", async () => {
    server.use(
      http.post("*/api/monitors", () =>
        HttpResponse.json(
          { error: { code: "rate_limited", message: "monitor creation limit reached" } },
          { status: 429, headers: { "retry-after": "600" } },
        ),
      ),
    );
    render(<AddMonitorForm />);
    fill("https://example.com");
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("limit reached");
  });
});
