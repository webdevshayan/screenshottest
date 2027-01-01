// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { server } from "../helpers/msw-server";
import { http, HttpResponse } from "msw";

const refreshMock = vi.fn();
const confirmMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: refreshMock }),
}));

import { MonitorActions } from "@/components/MonitorActions";

const MID = "11111111-2222-4333-8444-555555555555";
const RUN_ID = "99999999-8888-4777-8666-555555555555";
const DIFF_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function mount(props: Partial<Parameters<typeof MonitorActions>[0]> = {}): void {
  render(
    <MonitorActions
      monitorId={MID}
      status="active"
      baselineRunId={null}
      lastOkRunId={RUN_ID}
      latestDiffId={DIFF_ID}
      {...props}
    />,
  );
}

interface Captured {
  method: string;
  url: string;
  body?: unknown;
}

function capture(handler: (c: Captured) => Response | Promise<Response>): void {
  server.use(
    http.post("*/api/monitors/:id/run", (info) =>
      handler({ method: "POST", url: info.request.url }),
    ),
    http.patch(`*/api/monitors/${MID}`, async (info) =>
      handler({
        method: "PATCH",
        url: info.request.url,
        body: (await info.request.json()) as unknown,
      }),
    ),
    http.post("*/api/shares", async (info) =>
      handler({
        method: "POST",
        url: info.request.url,
        body: (await info.request.json()) as unknown,
      }),
    ),
    http.delete(`*/api/monitors/${MID}`, (info) =>
      handler({ method: "DELETE", url: info.request.url }),
    ),
  );
}

function ok(): Response {
  return HttpResponse.json({ ok: true }, { status: 200 });
}

afterEach(() => {
  cleanup();
  refreshMock.mockClear();
  confirmMock.mockReset();
  vi.stubGlobal("confirm", undefined);
  server.resetHandlers();
});

async function click(name: RegExp): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(refreshMock).toHaveBeenCalled());
}

describe("MonitorActions", () => {
  it("run now hits POST /api/monitors/{id}/run", async () => {
    const seen: Captured[] = [];
    capture((c) => {
      seen.push(c);
      return ok();
    });
    mount();
    await click(/Run now/);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url).toContain(`/api/monitors/${MID}/run`);
  });

  it("pause and resume PATCH the status field", async () => {
    const seen: Captured[] = [];
    capture((c) => {
      seen.push(c);
      return ok();
    });
    mount();
    await click(/Pause/);
    expect(seen[0]?.method).toBe("PATCH");
    expect(seen[0]?.body).toEqual({ status: "paused" });

    cleanup();
    mount({ status: "paused" });
    await click(/Resume/);
    expect(seen[1]?.body).toEqual({ status: "active" });
  });

  it("set baseline pins the last ok run; unpin sends null", async () => {
    const seen: Captured[] = [];
    capture((c) => {
      seen.push(c);
      return ok();
    });
    mount();
    await click(/Set baseline/);
    expect(seen[0]?.body).toEqual({ baselineRunId: RUN_ID });

    cleanup();
    mount({ baselineRunId: RUN_ID });
    await click(/Unpin baseline/);
    expect(seen[1]?.body).toEqual({ baselineRunId: null });
  });

  it("set baseline is disabled without a successful run", () => {
    mount({ lastOkRunId: null });
    const button = screen.getByRole("button", { name: /Set baseline/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("share posts the latest diff id to /api/shares", async () => {
    const seen: Captured[] = [];
    capture((c) => {
      seen.push(c);
      return ok();
    });
    mount();
    await click(/Share/);
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url).toContain("/api/shares");
    expect(seen[0]?.body).toEqual({ diffId: DIFF_ID });
  });

  it("share is disabled without a diff", () => {
    mount({ latestDiffId: null });
    const button = screen.getByRole("button", { name: /Share/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("delete asks for confirmation; declining sends nothing, confirming DELETEs", async () => {
    const seen: Captured[] = [];
    capture((c) => {
      seen.push(c);
      return ok();
    });

    confirmMock.mockReturnValue(false);
    vi.stubGlobal("confirm", confirmMock);
    mount();
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    expect(confirmMock).toHaveBeenCalledWith("Delete this monitor and all of its runs?");
    // declined → no request, no refresh
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toHaveLength(0);
    expect(refreshMock).not.toHaveBeenCalled();

    confirmMock.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe("DELETE");
    expect(seen[0]?.url).toContain(`/api/monitors/${MID}`);
  });

  it("buttons disable while an action is pending", async () => {
    let release: ((value: Response) => void) | undefined;
    capture(() => new Promise<Response>((resolve) => {
      release = resolve;
    }));
    mount();
    fireEvent.click(screen.getByRole("button", { name: /Run now/ }));
    const running = (await screen.findByRole("button", { name: /Running…/ })) as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Pause/ }) as HTMLButtonElement).disabled).toBe(true);
    release?.(ok());
    await waitFor(() =>
      expect((screen.getByRole("button", { name: /Run now/ }) as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("renders the envelope error inline when the server rejects", async () => {
    capture(() =>
      HttpResponse.json(
        { error: { code: "rate_limited", message: "run-now limit reached" } },
        { status: 429 },
      ),
    );
    mount();
    fireEvent.click(screen.getByRole("button", { name: /Run now/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("run-now limit reached");
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
