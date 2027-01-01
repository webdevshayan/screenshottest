// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { server } from "../helpers/msw-server";
import { http, HttpResponse } from "msw";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: pushMock, refresh: vi.fn() }),
}));

import { ShareActions } from "@/components/ShareActions";

// ShareActions island (BUILD_PLAN T27): copy link (clipboard + feedback),
// revoke flow (confirm → DELETE /api/shares → redirect dashboard), inline
// errors only.

const SLUG = "AbCdEfghij_-0123456789";
const URL = `http://localhost:3000/d/${SLUG}`;

beforeEach(() => cleanup());
afterEach(() => {
  cleanup();
  pushMock.mockClear();
  server.resetHandlers();
  vi.unstubAllGlobals();
});

function stubClipboard(writeText: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

describe("ShareActions — copy link", () => {
  it("renders the full public URL and copies it to the clipboard with feedback", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    stubClipboard(writeText);
    render(<ShareActions slug={SLUG} url={URL} />);
    expect(screen.getByText(URL)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL));
    expect(await screen.findByRole("button", { name: /Copied!/ })).toBeDefined();
  });

  it("clipboard failure → inline error (no alert)", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    render(<ShareActions slug={SLUG} url={URL} />);
    fireEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("copy the link manually");
  });
});

describe("ShareActions — revoke", () => {
  const confirmMock = vi.fn();

  it("declined confirm sends nothing", async () => {
    confirmMock.mockReturnValue(false);
    vi.stubGlobal("confirm", confirmMock);
    let requests = 0;
    server.use(http.delete("*/api/shares", () => {
      requests += 1;
      return HttpResponse.json({ ok: true });
    }));
    render(<ShareActions slug={SLUG} url={URL} />);
    fireEvent.click(screen.getByRole("button", { name: /Revoke/ }));
    await new Promise((r) => setTimeout(r, 50));
    expect(confirmMock).toHaveBeenCalled();
    expect(requests).toBe(0);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("confirmed revoke DELETEs the slug and redirects to the dashboard", async () => {
    confirmMock.mockReturnValue(true);
    vi.stubGlobal("confirm", confirmMock);
    let seenBody: unknown = null;
    server.use(
      http.delete("*/api/shares", async (info) => {
        seenBody = (await info.request.json()) as unknown;
        return HttpResponse.json({ ok: true });
      }),
    );
    render(<ShareActions slug={SLUG} url={URL} />);
    fireEvent.click(screen.getByRole("button", { name: /Revoke/ }));
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/dashboard"));
    expect(seenBody).toEqual({ slug: SLUG });
    expect(screen.getByRole("button", { name: /Revoke/ }).getAttribute("disabled")).toBeNull();
  });

  it("revoke failure renders the envelope message inline", async () => {
    confirmMock.mockReturnValue(true);
    vi.stubGlobal("confirm", confirmMock);
    server.use(
      http.delete("*/api/shares", () =>
        HttpResponse.json(
          { error: { code: "rate_limited", message: "share limit reached" } },
          { status: 429 },
        ),
      ),
    );
    render(<ShareActions slug={SLUG} url={URL} />);
    fireEvent.click(screen.getByRole("button", { name: /Revoke/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("share limit reached");
    expect(pushMock).not.toHaveBeenCalled();
  });
});
