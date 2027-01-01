import { chromium } from "playwright";
import { createBrowserHandle } from "./playwright-page";
import type { BrowserHandle, BrowserLauncher, LaunchOptions } from "./types";

// Local launcher (ARCHITECTURE §5.2): the FULL `playwright` package — dev,
// test and local E2E only. Resolves browsers from the local cache
// (~/.cache/ms-playwright, chromium-1200 = Chromium 143). This file is the
// ONLY server module allowed to import full `playwright` (grep guard, T14);
// the serverless path imports playwright-core instead, so E2E tooling never
// lands in serverless bundles.

export class LocalLauncher implements BrowserLauncher {
  readonly id = "local" as const;

  async launch(options: LaunchOptions = {}): Promise<BrowserHandle> {
    const browser = await chromium.launch({
      headless: options.headless ?? true,
      ...(options.hostResolverRules
        ? { args: [`--host-resolver-rules=${options.hostResolverRules}`] }
        : {}),
    });
    return createBrowserHandle(browser);
  }
}

export function createLocalLauncher(): BrowserLauncher {
  return new LocalLauncher();
}
