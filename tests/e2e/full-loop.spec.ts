// E2E full-loop smoke (BUILD_PLAN T33, TEST_PLAN §5) — LOCAL ONLY.
// Real Chromium from ~/.cache/ms-playwright (chromium-1200 — no download),
// real `next build && next start`, real fixture site, real libsql file DB.
// Excluded from `npm test` and from CI (zero browsers by design) — this suite
// is the local release gate and pre-deploy sanity for the orchestrator.
//
// SEC-02 sanity record (MANUAL-at-authoring note, SECURITY.md): both fixture
// variants fire hostile in-page fetches — http://169.254.169.254/…,
// http://10.0.0.5/exfil, http://127.0.0.2:9/probe (dead port). The abort
// evidence for those targets is proven network-level in
// tests/e2e/engine-proof.test.ts (per-request gate aborts private/metadata
// subresources); THIS spec proves the captures still succeed with those
// hostile pages live — i.e. containment does not break the product loop.
//
// T30 keyboard-walkthrough record (MANUAL check): step 1 asserts the layout
// skip link is the FIRST tab stop on a fresh page, and the login form is
// reached with Tab-only navigation; the forms themselves are
// label/aria-covered by tests/components/a11y-asserts.test.ts.
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildAndStartApp,
  startFixtureHarness,
  E2E_PASSWORD,
  type AppHarness,
  type Fixture,
} from "./run";

let app: AppHarness;
let fixture: Fixture;
let browser: Browser;

beforeAll(async () => {
  fixture = await startFixtureHarness();
  app = await buildAndStartApp();
  browser = await chromium.launch();
}, 600_000);

afterAll(async () => {
  if (app !== undefined) {
    console.log(`[e2e] app server logs (tail):\n${app.logs().slice(-2000)}`);
  }
  await browser?.close();
  await app?.dispose();
  await fixture?.dispose();
}, 120_000);

describe("full loop (TEST_PLAN §5)", () => {
  it("login → add monitor → run → flip → diff → share → revoke → delete", { timeout: 300_000 }, async () => {
    try {
    const ctx = await browser.newContext();
    const page: Page = await ctx.newPage();
    page.on("dialog", (dialog) => void dialog.accept());
    page.on("response", (res) => {
      if (res.url().includes("/api/")) {
        console.log(`[e2e] ${res.request().method()} ${res.url()} → ${res.status()}`);
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.log(`[e2e console] ${msg.text()}`);
    });

    /**
     * Click "Run now" and resolve with the POST URL (contains the monitor id).
     * NOTE: the response BODY is never read here — playwright cannot replay a
     * body the page's own fetch() already consumed (res.text() hangs); the
     * run outcome is asserted through the UI state instead (baseline explainer
     * vs. a "% changed" badge), which is exactly what TEST_PLAN §5 pins.
     */
    async function clickRunNow(): Promise<string> {
      const resPromise = page.waitForResponse(
        (r) => r.url().includes("/run") && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Run now" }).click();
      const res = await resPromise;
      return res.url();
    }

    // 1. logged-out /dashboard redirects to /login; skip link is tab stop 1;
    //    security headers present on page AND API responses (T32 runtime proof)
      console.log("[e2e] step 1: logged-out redirect");
    const firstRes = await page.goto(`${app.baseUrl}/dashboard`);
    await page.waitForURL(/\/login$/);
    expect(page.url()).toMatch(/\/login$/);
    expect(firstRes?.headers()["x-frame-options"]).toBe("DENY");
    expect(firstRes?.headers()["x-content-type-options"]).toBe("nosniff");
    expect(firstRes?.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    const healthRes = await page.request.get(`${app.baseUrl}/api/healthz`);
    expect(healthRes.status()).toBe(200);
    expect(healthRes.headers()["x-frame-options"]).toBe("DENY");
    await page.keyboard.press("Tab");
    const firstTab = await page.evaluate(() => document.activeElement?.textContent ?? "");
    expect(firstTab).toContain("Skip to content");

    // 2. login → add the /v1 monitor (Tab reaches the password field)
      console.log("[e2e] step 2: login + add monitor");
    await page.keyboard.press("Tab");
    await page.locator("#password").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/dashboard$/);
    await page.locator("#monitor-url").fill(`${fixture.baseUrl}/v1`);
    await page.getByRole("button", { name: "Add monitor" }).click();
    await page.getByText("never run").waitFor({ state: "visible", timeout: 30_000 });

    // 3. run now → baseline semantics: "last run: ok" appears, NO "% changed"
      console.log("[e2e] step 3: first run (baseline)");
    //    badge (ratio null), and the monitor-detail overlay panel explains
    //    "next run will be compared"
    const runUrl = await clickRunNow();
    await page.getByText("last run: ok").waitFor({ state: "visible", timeout: 90_000 });
    await expect.poll(() => page.getByText(/% changed/).count(), { timeout: 30_000 }).toBe(0);
    const monitorId = runUrl.match(/\/api\/monitors\/([\w-]+)\/run/)![1]!;

    // detail page: baseline explainer (the ratio-null first run)
    await page.goto(`${app.baseUrl}/m/${monitorId}`);
    await page
      .getByText(/Baseline captured — the next run will be compared/)
      .first()
      .waitFor({ state: "visible" });

    // 4. fixture flips to /v2 → run now → diff row with ratio > 0
      console.log("[e2e] step 4: flip + second run");
    await fixture.flip();
    await page.goto(`${app.baseUrl}/dashboard`);
    await clickRunNow();
    const badge = page.getByText(/% changed/);
    await badge.waitFor({ state: "visible", timeout: 90_000 });
    const ratio = Number((await badge.textContent())!.match(/(\d+\.\d+)%/)![1]);
    expect(ratio).toBeGreaterThan(0);

    // 5. history shows two runs; the trend chart plots the measured point
      console.log("[e2e] step 5: history + trend");
    await page.goto(`${app.baseUrl}/m/${monitorId}`);
    await expect
      .poll(() => page.locator("table tbody tr").count(), { timeout: 30_000 })
      .toBe(2);
    await expect
      .poll(() => page.locator("svg[data-testid='trend-chart'] circle").count(), { timeout: 30_000 })
      .toBe(1);
    // vision summary present (pixel-only chain — no provider keys locally)
    await page.getByText(/Vision summary/).waitFor({ state: "visible" });

    // 6. share → open /d/{slug} in a FRESH logged-out context → images render
      console.log("[e2e] step 6: share + anon view");
    await page.getByRole("button", { name: "Share" }).click();
    await page.getByText(/\/d\/[A-Za-z0-9_-]{22}/).waitFor({ state: "visible" });
    const shareText = await page.getByText(/\/d\/[A-Za-z0-9_-]{22}/).textContent();
    const slug = shareText!.match(/([A-Za-z0-9_-]{22})$/)![1]!;

    const anon = await browser.newContext();
    const anonPage = await anon.newPage();
    await anonPage.goto(`${app.baseUrl}/d/${slug}`);
    await anonPage.getByText("Visual diff report").waitFor({ state: "visible" });
    // three panels render through expiring /api/storage URLs that actually load
    await anonPage.waitForFunction(
      () => {
        const imgs = [...document.querySelectorAll("img")];
        return imgs.length === 3 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      },
      { timeout: 30_000 },
    );
    const srcs = await anonPage.locator("img").evaluateAll((imgs) =>
      imgs.map((i) => i.getAttribute("src")),
    );
    for (const src of srcs) {
      expect(src!.startsWith("/api/storage/")).toBe(true);
    }

    // 7. revoke → the slug 404s for the still-open anonymous context
      console.log("[e2e] step 7: revoke + 404");
    await page.getByRole("button", { name: "Revoke" }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 30_000 });
    await anonPage.goto(`${app.baseUrl}/d/${slug}`);
    await anonPage.getByText("404 — page not found").waitFor({ state: "visible" });
    await anon.close();

    // 8. delete monitor → cascade leaves an empty dashboard
      console.log("[e2e] step 8: delete monitor");
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByText("No monitors yet").waitFor({ state: "visible", timeout: 30_000 });
    await ctx.close();
    } catch (err) {
      console.log(`[e2e] app server logs:\n${app.logs().slice(-3000)}`);
      throw err;
    }
  });
});
