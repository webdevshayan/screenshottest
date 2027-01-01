// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

vi.mock("next/link", () => ({
  default: function MockLink({
    href,
    children,
  }: {
    href: string;
    children?: React.ReactNode;
  }) {
    return <a href={href}>{children}</a>;
  },
}));

import HomePage from "@/app/page";
import PricingPage from "@/app/pricing/page";

// T29 copy contracts (BUILD_PLAN AC): the pricing card states the price, the
// monitor count, and the beta/operator-managed honesty strip; both marketing
// pages are pure static content — importing the DB layer would break the SSG
// posture, so the module sources are scanned as part of the contract.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("pricing page copy contract", () => {
  beforeEach(() => cleanup());

  it("states $19/mo and the 20-monitor count", () => {
    render(<PricingPage />);
    expect(screen.getByText("$19")).toBeDefined();
    expect(screen.getByText("/ month")).toBeDefined();
    expect(screen.getByText(/up to 20 monitors/)).toBeDefined();
  });

  it("carries the beta / operator-managed honesty strip", () => {
    render(<PricingPage />);
    const strip = screen.getByText(/Beta: billing is operator-managed/);
    expect(strip.textContent).toContain("operator-managed");
    // Hobby-cron honesty: checks run up to 2x/day on the current plan
    expect(strip.textContent).toContain("2×/day");
  });

  it("lists the plan features", () => {
    render(<PricingPage />);
    expect(screen.getByText(/Up to 20 monitored pages/)).toBeDefined();
    expect(screen.getByText(/pixel diffs/)).toBeDefined();
    expect(screen.getByText(/AI vision summaries/)).toBeDefined();
    expect(screen.getByText(/Email \+ webhook alerts/)).toBeDefined();
    expect(screen.getByText(/Run history, trend chart/)).toBeDefined();
    expect(screen.getByText(/public share links/)).toBeDefined();
  });

  it("CTAs are sign-in and request-access (no checkout in v1)", () => {
    render(<PricingPage />);
    const signIn = screen.getByRole("link", { name: "Sign in" });
    expect(signIn.getAttribute("href")).toBe("/login");
    const request = screen.getByRole("link", { name: "Request access" });
    expect(request.getAttribute("href")).toMatch(/^mailto:/);
    // D3: no checkout — the ONLY links on the page are the two CTAs above
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(2);
  });
});

describe("landing page copy contract", () => {
  beforeEach(() => cleanup());

  it("has a hero, how-it-works strip, and honest-limits note", () => {
    render(<HomePage />);
    expect(screen.getByRole("heading", { level: 1 })).toBeDefined();
    expect(screen.getByRole("heading", { name: /How it works/ })).toBeDefined();
    expect(screen.getByText(/2×\/day/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeDefined();
    expect(screen.getByRole("link", { name: "See pricing" })).toBeDefined();
  });
});

describe("marketing pages stay SSG (no DB reads)", () => {
  it("neither marketing page module touches the DB layer", () => {
    for (const file of ["src/app/page.tsx", "src/app/pricing/page.tsx"]) {
      const src = readFileSync(path.join(root, file), "utf8");
      expect(src, file).not.toMatch(/@\/db|getDb|queries/);
    }
  });
});
