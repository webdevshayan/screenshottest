import { getSecrets } from "@/lib/secrets";
import type { FetchLike } from "@/lib/ssrf";
import type { AlertPayload, AlertSendResult } from "./payload";
import { alertBodyText, alertSubject } from "./template";

// Email alert channel via Resend (ARCHITECTURE §9, BUILD_PLAN T23, D1):
// POST { from, to, subject, text } to the PINNED host api.resend.com/emails —
// plain-text template, no HTML. Config gate: ALL of RESEND_API_KEY +
// ALERT_FROM_EMAIL + OPERATOR_ALERT_EMAIL must be present; otherwise the
// channel reports skipped "missing-config" (the default in this environment —
// no key exists, so runtime verification is deferred to deploy, same posture
// as ShipLog email; the channel is fully msw-verified here).
//
// THE fetch( CALL SITE of this module (SEC-02 census: exactly one per
// src/lib/alerts/* gateway file). Never throws — every failure mode (missing
// config, timeout, non-2xx, redirect, oversize, network) degrades to a
// failed/skipped result so a dead channel can never starve the run pipeline.

/** Pinned endpoint (SEC-02: hardcoded host, single call site). */
export const RESEND_EMAIL_ENDPOINT = "https://api.resend.com/emails";

/** Channel deadline (same family as the webhook: 10 s). */
export const EMAIL_TIMEOUT_MS = 10_000;

/** Response byte cap (64 KB — the API only returns a small JSON receipt). */
export const MAX_EMAIL_RESPONSE_BYTES = 64 * 1024;

export interface EmailAlertOptions {
  /** Fully built uniform payload (no secrets — SEC-06). */
  payload: AlertPayload;
  /** Config overrides (tests); default `getSecrets()`. */
  apiKey?: string;
  fromEmail?: string;
  toEmail?: string;
  /** Deadline (default 10 000 ms); injectable for tests. */
  timeoutMs?: number;
  /** Response byte cap (default 64 KB); injectable for tests. */
  maxResponseBytes?: number;
  /** Injectable fetch (msw in tests); default global fetch. */
  fetchImpl?: FetchLike;
  /** Caller signal (the pipeline's watchdog signal). */
  signal?: AbortSignal;
}

/**
 * Deliver one alert email through Resend. NEVER throws into the pipeline.
 */
export async function sendEmailAlert(options: EmailAlertOptions): Promise<AlertSendResult> {
  const secrets = getSecrets();
  const apiKey = options.apiKey ?? secrets.resendApiKey;
  const fromEmail = options.fromEmail ?? secrets.alertFromEmail;
  const toEmail = options.toEmail ?? secrets.operatorAlertEmail;
  if (
    apiKey === undefined ||
    apiKey.length === 0 ||
    fromEmail === undefined ||
    fromEmail.length === 0 ||
    toEmail === undefined ||
    toEmail.length === 0
  ) {
    return { status: "skipped", reason: "missing-config" };
  }

  const timeoutMs = options.timeoutMs ?? EMAIL_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? MAX_EMAIL_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(RESEND_EMAIL_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from: fromEmail,
        to: toEmail,
        subject: alertSubject(
          options.payload.monitorName,
          options.payload.pixelRatio,
          options.payload.thresholdPct,
        ),
        text: alertBodyText(options.payload),
      }),
      redirect: "manual",
      signal:
        options.signal !== undefined
          ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) {
      return { status: "failed", reason: "email gateway responded with a redirect (not followed)" };
    }
    if (!response.ok) {
      return { status: "failed", reason: `email gateway responded HTTP ${response.status}` };
    }
    const size = await discardCapped(response, maxBytes);
    if (size === "over-cap") {
      return { status: "failed", reason: "email gateway response exceeds the size cap" };
    }
    return { status: "sent" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return { status: "failed", reason: `email delivery failed: ${message}` };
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
