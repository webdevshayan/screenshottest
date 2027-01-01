import {
  getDefaultSsrfResolver,
  validateRedirectChain,
  validateTarget,
  type FetchLike,
  type ResolvedAddress,
  type SsrfResolver,
} from "@/lib/ssrf";
import { MAX_STORAGE_OBJECT_BYTES } from "@/lib/storage/types";
import type {
  BrowserHandle,
  ContextHandle,
  ViewportSpec,
} from "./types";

// Capture pipeline (ARCHITECTURE §4.1 capture step, SEC-03):
//   pre-flight (ssrf.validateTarget + redirect-chain probe) → context/page →
//   per-request interception gate (scheme + blocklist, memoized resolve) →
//   goto(finalUrl) → 2 s network-idle settle → fullPage screenshot with
//   height cap → ≤8 MB size check.
//
// Hostile targets abort BEFORE any context is created; the watchdog closes
// the context and reports status "timeout"; oversize reports "failed" and
// never returns bytes. Launcher-agnostic: handle is injected (FakeLauncher in
// tests, local/serverless in production).

export interface CaptureOptions {
  viewport: ViewportSpec;
  /** Watchdog + per-operation bound (default 25 000 ms — ARCH §4.4). */
  timeoutMs?: number;
  allowlistHosts?: string[];
  /** Injectable DNS resolver (unit/integration tests); default real DNS. */
  resolve?: SsrfResolver;
  /** Injectable fetch for the redirect probe (default global fetch). */
  fetchImpl?: FetchLike;
  probe?: { hops?: number; bytes?: number; timeoutMs?: number };
  /** fullPage height cap (default 20 000 px — ARCH §5.3). */
  heightCapPx?: number;
  /** Screenshot byte cap (default 8 MB — ARCH §4.4). */
  maxBytes?: number;
}

export type CaptureOutcome =
  | {
      status: "ok";
      bytes: Uint8Array;
      httpStatus: number | null;
      finalUrl: string;
      blockedRequests: number;
      clipped: boolean;
    }
  | { status: "timeout"; reason: string; blockedRequests: number }
  | {
      status: "failed";
      reason: string;
      httpStatus: number | null;
      blockedRequests: number;
    };

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_HEIGHT_CAP_PX = 20_000;
const SETTLE_TIMEOUT_MS = 2_000; // "2 s network-idle settle" (ARCH §4.1)
const SETTLE_IDLE_MS = 500;
const GATE_MEMO_MS = 500; // per-request resolve memoization (SEC-02)

function noop(): void {}

/** 500 ms memoizing wrapper around the resolver, scoped to one capture run. */
function memoizedResolve(resolve: SsrfResolver | undefined): SsrfResolver {
  const cache = new Map<string, { expiresAt: number; value: Promise<ResolvedAddress[]> }>();
  return (hostname) => {
    const now = Date.now();
    const hit = cache.get(hostname);
    if (hit !== undefined && hit.expiresAt > now) {
      return hit.value;
    }
    const value =
      resolve !== undefined ? resolve(hostname) : getDefaultSsrfResolver()(hostname);
    cache.set(hostname, { expiresAt: now + GATE_MEMO_MS, value });
    return value;
  };
}

/**
 * Capture one page. Never throws — failures come back as outcome objects so
 * the cron loop can record the run row and continue with the next monitor.
 */
export async function capturePage(
  handle: BrowserHandle,
  target: string,
  options: CaptureOptions,
): Promise<CaptureOutcome> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const heightCapPx = options.heightCapPx ?? DEFAULT_HEIGHT_CAP_PX;
  const maxBytes = options.maxBytes ?? MAX_STORAGE_OBJECT_BYTES;
  const validateOptions = {
    allowlistHosts: options.allowlistHosts,
    resolve: options.resolve,
  };

  // 1. pre-flight: scheme/literal/blocklist/DNS — no DNS for IP literals.
  const preflight = await validateTarget(target, validateOptions);
  if (!preflight.ok) {
    return { status: "failed", reason: `preflight: ${preflight.reason}`, httpStatus: null, blockedRequests: 0 };
  }

  // 2. pre-flight: redirect-chain probe — every hop re-validated before fetch.
  const chain = await validateRedirectChain(
    options.fetchImpl ?? fetch,
    target,
    { ...validateOptions, ...options.probe },
  );
  if (!chain.ok) {
    return { status: "failed", reason: chain.reason, httpStatus: null, blockedRequests: 0 };
  }
  const finalUrl = chain.finalUrl;

  // 3. browser context + page + interception gate.
  let context: ContextHandle;
  try {
    context = await handle.newContext(options.viewport);
  } catch (error) {
    return {
      status: "failed",
      reason: `context: ${(error as Error).message}`,
      httpStatus: null,
      blockedRequests: 0,
    };
  }

  let blockedRequests = 0;
  let watchdogFired = false;
  let fireWatchdog: () => void = noop;
  const watchdogPromise = new Promise<"watchdog">((resolve) => {
    fireWatchdog = () => {
      watchdogFired = true;
      resolve("watchdog");
    };
  });

  const work = async (): Promise<CaptureOutcome> => {
    const page = await context.newPage();
    page.setDefaultTimeoutMs(timeoutMs);
    const resolveForGate = memoizedResolve(options.resolve);

    // Gate BEFORE goto: every request (document + subresources) passes the
    // same blocklist; fail-closed on resolver errors.
    await page.gateRequests(async (request) => {
      try {
        const verdict = await validateTarget(request.url, {
          allowlistHosts: options.allowlistHosts,
          resolve: resolveForGate,
        });
        if (!verdict.ok) {
          blockedRequests += 1;
          await request.abort();
          return;
        }
        await request.continue();
      } catch {
        blockedRequests += 1;
        await request.abort();
      }
    });

    const goto = await page.goto(finalUrl, { timeoutMs });
    try {
      await page.waitForNetworkIdle({ idleTimeMs: SETTLE_IDLE_MS, timeoutMs: SETTLE_TIMEOUT_MS });
    } catch {
      // settle is best-effort (ARCH §4.1: 2 s idle cap)
    }

    const height = await page.pageHeightPx();
    const clipped = height > heightCapPx;
    const bytes = await page.screenshot(
      clipped
        ? {
            fullPage: false,
            clip: { x: 0, y: 0, width: options.viewport.width, height: heightCapPx },
          }
        : { fullPage: true },
    );

    if (bytes.length > maxBytes) {
      return {
        status: "failed",
        reason: "screenshot exceeds the size cap",
        httpStatus: goto.status,
        blockedRequests,
      };
    }

    return {
      status: "ok",
      bytes,
      httpStatus: goto.status,
      finalUrl: goto.url,
      blockedRequests,
      clipped,
    };
  };

  const timer = setTimeout(() => {
    void context.close().catch(noop); // watchdog breach: kill the context
    fireWatchdog();
  }, timeoutMs);

  try {
    const raced = await Promise.race([
      work().catch((error: unknown) => {
        if (watchdogFired) {
          return { status: "timeout", reason: "watchdog", blockedRequests } as CaptureOutcome;
        }
        return {
          status: "failed",
          reason: (error as Error).message,
          httpStatus: null,
          blockedRequests,
        } as CaptureOutcome;
      }),
      watchdogPromise,
    ]);
    if (raced === "watchdog") {
      return { status: "timeout", reason: "watchdog", blockedRequests };
    }
    return raced;
  } finally {
    clearTimeout(timer);
    await context.close().catch(noop);
  }
}
