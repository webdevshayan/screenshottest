import chromiumServerless from "@sparticuz/chromium";
import { chromium as pwChromium } from "playwright-core";
import { createBrowserHandle } from "./playwright-page";
import type { BrowserHandle, BrowserLauncher, LaunchOptions } from "./types";

// Serverless launcher (ARCHITECTURE §5.2, Vercel cron path): playwright-core +
// @sparticuz/chromium (lockstep pins: 1.57.0 ↔ 143.0.4 — Chromium 143 on both
// paths, ARCHITECTURE §14 pairing rule). Graphics stack off; extraction to
// /tmp happens at cold start (chromium.executablePath()). NEVER imports full
// `playwright` (grep guard) — next.config.ts keeps both packages external.

export class ServerlessLauncher implements BrowserLauncher {
  readonly id = "serverless" as const;

  async launch(options: LaunchOptions = {}): Promise<BrowserHandle> {
    // graphics off BEFORE reading args — the arg set depends on graphicsMode
    chromiumServerless.setGraphicsMode = false;
    const executablePath = await chromiumServerless.executablePath();
    const args = [...chromiumServerless.args];
    if (options.hostResolverRules !== undefined) {
      args.push(`--host-resolver-rules=${options.hostResolverRules}`);
    }
    const browser = await pwChromium.launch({
      args,
      executablePath,
      headless: options.headless ?? true,
    });
    return createBrowserHandle(browser);
  }
}

export function createServerlessLauncher(): BrowserLauncher {
  return new ServerlessLauncher();
}
