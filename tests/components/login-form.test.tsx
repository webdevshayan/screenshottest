// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { server } from "../helpers/msw-server";
import { http, HttpResponse } from "msw";

// LoginForm island tests — msw active (onUnhandledFrame: "error"), so any
// stray network request fails the suite.

const replaceMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), refresh: vi.fn() }),
}));

import { LoginForm } from "@/components/LoginForm";

afterEach(() => {
  cleanup();
  replaceMock.mockClear();
});

function fillPassword(value: string): void {
  const input = screen.getByLabelText("Operator password");
  fireEvent.change(input, { target: { value } });
}

async function submit(): Promise<void> {
  const button = screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(false));
}

describe("LoginForm", () => {
  it("renders a labeled password input (masked, autocomplete current-password)", () => {
    render(<LoginForm />);
    const input = screen.getByLabelText("Operator password") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("current-password");
    expect(screen.queryByText(/invalid credentials/i)).toBeNull();
  });

  it("shows a single generic error on 401 and never echoes the password", async () => {
    server.use(
      http.post("*/api/auth/login", async () => HttpResponse.json(
        { error: { code: "unauthorized", message: "invalid credentials" } },
        { status: 401 },
      )),
    );
    render(<LoginForm />);
    fillPassword("typed-secret-hunter2");
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Invalid credentials. Please try again.");
    expect(document.body.textContent).not.toContain("typed-secret-hunter2");
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("submits JSON { password } and routes to /dashboard on success", async () => {
    let captured: { password?: string } = {};
    server.use(
      http.post("*/api/auth/login", async (req) => {
        captured = (await req.request.json()) as { password?: string };
        return HttpResponse.json(
          { ok: true },
          { status: 200, headers: { "set-cookie": "st_session=x" } },
        );
      }),
    );
    render(<LoginForm />);
    fillPassword("correct-password");
    await submit();
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/dashboard"));
    expect(captured.password).toBe("correct-password");
    // no error state after success
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("disables the form while pending", async () => {
    const holder: { release?: (value: Response) => void } = {};
    server.use(
      http.post("*/api/auth/login", () => new Promise<Response>((resolve) => {
        holder.release = resolve;
      })),
    );
    render(<LoginForm />);
    fillPassword("slow-password");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    // while the request is in flight the button shows pending state + disabled
    const pendingButton = (await screen.findByRole("button", {
      name: "Signing in…",
    })) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    const input = screen.getByLabelText("Operator password") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    holder.release?.(
      HttpResponse.json({ error: { code: "unauthorized", message: "invalid credentials" } }, { status: 401 }),
    );
    const finalButton = (await waitFor(() =>
      screen.getByRole("button", { name: "Sign in" }),
    )) as HTMLButtonElement;
    expect(finalButton.disabled).toBe(false);
  });

  it("shows a network error state when fetch rejects", async () => {
    server.use(
      http.post("*/api/auth/login", () => HttpResponse.error()),
    );
    render(<LoginForm />);
    fillPassword("whatever");
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Network error");
  });
});
