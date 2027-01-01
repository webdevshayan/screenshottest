import { getSecrets } from "@/lib/secrets";
import {
  assertPublicEndpoint,
  type FetchLike,
  type SsrfResolver,
} from "@/lib/ssrf";
import type { AlertPayload, AlertSendResult } from "./payload";

// Webhook alert channel (ARCHITECTURE §9, SEC-01/SEC-06): POST the uniform
// payload to the operator-configured ALERT_WEBHOOK_URL. The URL is
// USER-INFLUENCED config, so it goes through the SAME SSRF guard as capture —
// assertPublicEndpoint (https-only + full blocklist/DNS treatment) — validated
// at FETCH TIME, immediately before the single POST. A redirect response is a
// failure (never followed — the validated URL is the only reachable host).
//
// THE fetch( CALL SITE of this module (SEC-02 census: exactly one per
// src/lib/alerts/* gateway file). Failure modes — blocked URL, timeout, 5xx,
// oversize response, network error — degrade to { status: "failed" } and never
// throw into the run pipeline (same posture as the vision gateways).

export const WEBHOOK_TIMEOUT_MS = 10_000;
/** Response byte cap (ARCH §4.4: alert webhook response ≤64 KB). */
export const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;

export interface WebhookAlertOptions {
  /** Fully built uniform payload (no secrets — SEC-06). */
  payload: AlertPayload;
  /** Config override (tests); default `getSecrets().alertWebhookUrl`. */
  url?: string;
  /** Deadline (default 10 000 ms — ARCH §4.4); injectable for tests. */
  timeoutMs?: number;
  /** Response byte cap (default 64 KB); injectable for tests. */
  maxResponseBytes?: number;
  /** Injectable fetch (msw in tests); default global fetch. */
  fetchImpl?: FetchLike;
  /** Injectable DNS resolver (SSRF tests); default real DNS. */
  resolve?: SsrfResolver;
  /** Exact-host allowlist override (tests); default SCREENSHOT_ALLOWLIST_HOSTS. */
  allowlistHosts?: string[];
  /** Caller signal (the pipeline's watchdog signal). */
  signal?: AbortSignal;
}

/**
 * Deliver one webhook alert. NEVER throws — every failure mode returns a
 * failed/skipped result so a dead webhook can never starve the cron loop.
 */
export async function sendWebhookAlert(options: WebhookAlertOptions): Promise<AlertSendResult> {
  const url = options.url ?? getSecrets().alertWebhookUrl;
  if (url === undefined || url.length === 0) {
    return { status: "skipped", reason: "missing-config" };
  }

  // SSRF gate at fetch time (SEC-01/SEC-06): https-only + blocklist/DNS. A
  // blocked URL sends ZERO requests.
  const verdict = await assertPublicEndpoint(url, {
    resolve: options.resolve,
    allowlistHosts: options.allowlistHosts,
  });
  if (!verdict.ok) {
    return { status: "failed", reason: `webhook URL rejected by the SSRF guard: ${verdict.reason}` };
  }

  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? MAX_WEBHOOK_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options.payload),
      redirect: "manual",
      signal:
        options.signal !== undefined
          ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) {
      return { status: "failed", reason: "webhook responded with a redirect (not followed)" };
    }
    if (!response.ok) {
      return { status: "failed", reason: `webhook responded HTTP ${response.status}` };
    }
    const size = await discardCapped(response, maxBytes);
    if (size === "over-cap") {
      return { status: "failed", reason: "webhook response exceeds the size cap" };
    }
    return { status: "sent" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return { status: "failed", reason: `webhook delivery failed: ${message}` };
  }
}

/** Drain the response body with a hard byte cap; "over-cap" when exceeded. */
async function discardCapped(response: Response, maxBytes: number): Promise<"under-cap" | "over-cap"> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    return "over-cap";
  }
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return "under-cap";
  }
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return "under-cap";
      }
      total += value?.byteLength ?? 0;
      if (total > maxBytes) {
        return "over-cap";
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
