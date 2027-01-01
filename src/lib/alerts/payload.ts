import { getAppEnv } from "@/lib/env";
import { sanitizeVisionText } from "@/lib/vision/response";

// Uniform alert payload (ARCHITECTURE §9, SEC-06): the ONE JSON shape carried
// by every alert channel (webhook POST body, email plain-text template input).
//
// Hygiene rules (SEC-06, invariant I1):
//   - allowlist-shaped keys only, built as an EXPLICIT object literal — no
//     spread of untyped input ever reaches the payload;
//   - no secrets, no session material, no storage keys / storage URLs (the
//     share URL is the only link, and only when a share row exists);
//   - the vision summary is sanitized (control/bidi stripped — same plain-text
//     rules as visionMd, I7) and capped at 500 chars.

export const ALERT_PAYLOAD_EVENT = "visual_diff_alert" as const;

/** Hard cap for the vision summary carried in alert payloads (ARCH §9). */
export const ALERT_VISION_SUMMARY_MAX_CHARS = 500;

export interface AlertPayloadInput {
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  runId: string;
  diffId: string;
  /** Ratio in percent (0–100) — alerts only fire for a measured ratio. */
  pixelRatio: number;
  thresholdPct: number;
  /** Raw vision text (plain text, ≤2000 chars) — sanitized + capped here. */
  visionSummary: string | null;
  /** Public share URL — included ONLY when a share row exists. */
  shareUrl?: string | null;
  /** Public origin override (tests); default NEXT_PUBLIC_APP_URL. */
  appUrl?: string;
  /** Occurrence instant (tests); default now. */
  occurredAt?: Date;
}

export interface AlertPayload {
  event: typeof ALERT_PAYLOAD_EVENT;
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  runId: string;
  diffId: string;
  pixelRatio: number;
  thresholdPct: number;
  visionSummary: string;
  shareUrl?: string;
  appUrl: string;
  occurredAt: string;
}

/**
 * Build the uniform alert payload. Every field is copied explicitly from the
 * typed input (SEC-06: explicit object literal) — unknown/extra input can
 * never leak into the outgoing payload.
 */
export function buildAlertPayload(input: AlertPayloadInput): AlertPayload {
  const appUrl = input.appUrl ?? getAppEnv().NEXT_PUBLIC_APP_URL;
  const occurredAt = (input.occurredAt ?? new Date()).toISOString();
  const visionSummary = sanitizeVisionText(input.visionSummary ?? "").slice(
    0,
    ALERT_VISION_SUMMARY_MAX_CHARS,
  );
  const shareUrl = input.shareUrl ?? null;
  return {
    event: ALERT_PAYLOAD_EVENT,
    monitorId: input.monitorId,
    monitorName: input.monitorName,
    monitorUrl: input.monitorUrl,
    runId: input.runId,
    diffId: input.diffId,
    pixelRatio: input.pixelRatio,
    thresholdPct: input.thresholdPct,
    visionSummary,
    ...(shareUrl !== null ? { shareUrl } : {}),
    appUrl,
    occurredAt,
  };
}

// ---------------------------------------------------------------------------
// Uniform channel result — shared by the webhook and email channels (T22/T23)
// and consumed by the alert decision logic (T24).

export type AlertSendResult =
  | { status: "sent" }
  | { status: "failed"; reason: string }
  | { status: "skipped"; reason: string };

/** True when the channel result counts as a delivery ATTEMPT (sent or failed —
 * a skipped channel was not attempted at all). Used by the in-memory attempt
 * dedup (T24): failed attempts must not hot-loop a dead channel. */
export function isAlertAttempt(result: AlertSendResult): boolean {
  return result.status !== "skipped";
}
