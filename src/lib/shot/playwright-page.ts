import type { Browser, BrowserContext, Page } from "playwright-core";
import type {
  BrowserHandle,
  ContextHandle,
  InterceptedRequest,
  PageHandle,
  RequestGate,
  ScreenshotOptions,
} from "./types";

// Playwright → BrowserHandle adapters shared by BOTH launcher files. TYPE-ONLY
// import from playwright-core: erased at runtime, so the local launcher (full
// `playwright`) and the serverless launcher (`playwright-core`) share this code
// without adding a runtime import to either path. This module is also the ONLY
// place with the literal page.route interception wiring (SEC-02 census note —
// the capture pipeline registers gates via PageHandle.gateRequests).

export function createPageHandle(page: Page): PageHandle {
  return {
    gateRequests: async (gate: RequestGate) => {
      await page.route("**/*", async (route) => {
        const request: InterceptedRequest = {
          url: route.request().url(),
          abort: () => route.abort(),
          continue: () => route.continue(),
        };
        await gate(request);
      });
    },
    goto: async (url, options) => {
      const response = await page.goto(url, {
        timeout: options?.timeoutMs,
        waitUntil: "domcontentloaded",
      });
      return { status: response?.status() ?? null, url: page.url() };
    },
    waitForNetworkIdle: async ({ idleTimeMs, timeoutMs }) => {
      // playwright 1.57 exposes network-idle only via waitForLoadState
      // (no idleTime option) — race it against the caller's cap so a chatty
      // page cannot hang the capture; the watchdog stays the outer bound.
      void idleTimeMs;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cap = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      try {
        await Promise.race([page.waitForLoadState("networkidle"), cap]);
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    },
    pageHeightPx: async () =>
      page.evaluate<number>(() =>
        Math.max(
          document.documentElement.scrollHeight,
          document.body?.scrollHeight ?? 0,
        ),
      ),
    screenshot: async (options: ScreenshotOptions) => {
      const bytes = options.fullPage
        ? await page.screenshot({ fullPage: true, type: "png" })
        : await page.screenshot({
            type: "png",
            clip: options.clip,
          });
      return new Uint8Array(bytes);
    },
    setDefaultTimeoutMs: (ms: number) => {
      page.setDefaultTimeout(ms);
    },
    close: () => page.close(),
  };
}

export function createContextHandle(context: BrowserContext): ContextHandle {
  return {
    newPage: async () => createPageHandle(await context.newPage()),
    close: () => context.close(),
  };
}

export function createBrowserHandle(browser: Browser): BrowserHandle {
  return {
    newContext: async ({ width, height }) =>
      createContextHandle(await browser.newContext({ viewport: { width, height } })),
    close: () => browser.close(),
  };
}
