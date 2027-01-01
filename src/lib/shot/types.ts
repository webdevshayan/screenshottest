// Browser-launcher abstraction (ARCHITECTURE §5.2): callers receive a
// BrowserHandle and stay launcher-agnostic — the cron path (T16) and capture
// pipeline (T15) never know which Chromium produced the pages. Integration
// tests inject a FakeLauncher implementing these exact shapes (TEST_PLAN §1);
// real launches happen only via the local launcher (dev/E2E).

export interface ViewportSpec {
  width: number;
  height: number;
}

export interface InterceptedRequest {
  readonly url: string;
  abort(): Promise<void>;
  continue(): Promise<void>;
}

/** Per-request gate registered by the capture pipeline (page.route equivalent). */
export type RequestGate = (request: InterceptedRequest) => Promise<void> | void;

export interface GotoResult {
  /** HTTP status of the navigation (null when the response had none). */
  status: number | null;
  /** Final URL after browser-side redirects. */
  url: string;
}

export interface ScreenshotClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenshotOptions {
  fullPage: boolean;
  clip?: ScreenshotClip;
}

export interface PageHandle {
  /** Registers the per-request interception gate (all-resource pattern). */
  gateRequests(gate: RequestGate): Promise<void>;
  /** Navigates and resolves with the HTTP status + final URL. */
  goto(url: string, options?: { timeoutMs?: number }): Promise<GotoResult>;
  /** Best-effort network-idle settle (caller catches timeouts). */
  waitForNetworkIdle(options: { idleTimeMs: number; timeoutMs: number }): Promise<void>;
  /** Document scroll height in px (fullPage height cap math). */
  pageHeightPx(): Promise<number>;
  /** PNG screenshot (fullPage or clipped). */
  screenshot(options: ScreenshotOptions): Promise<Uint8Array>;
  setDefaultTimeoutMs(ms: number): void;
  close(): Promise<void>;
}

export interface ContextHandle {
  newPage(): Promise<PageHandle>;
  close(): Promise<void>;
}

export interface BrowserHandle {
  newContext(viewport: ViewportSpec): Promise<ContextHandle>;
  close(): Promise<void>;
}

export interface LaunchOptions {
  headless?: boolean;
  /** Value for --host-resolver-rules (see shot/host-resolver-rules.ts, T15). */
  hostResolverRules?: string;
}

export interface BrowserLauncher {
  launch(options?: LaunchOptions): Promise<BrowserHandle>;
  readonly id: "local" | "serverless";
}
