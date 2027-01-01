import type { Db } from "@/db";
import {
  getLatestAlertedAtForMonitor,
  getShareForDiff,
  markDiffAlerted,
  type AlertChannel,
} from "@/db/queries";
import { getAppUrl } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import { sendEmailAlert } from "./email";
import { buildAlertPayload, isAlertAttempt, type AlertPayload, type AlertSendResult } from "./payload";
import { sendWebhookAlert } from "./webhook";

// Alert decision (ARCHITECTURE §9, BUILD_PLAN T24, D6): trigger when the
// measured ratio is STRICTLY above the monitor threshold (equal never
// alerts; null never alerts), the monitor has not alerted within the 6 h
// dedup window, and the per-invocation send cap has room.
//
// Dedup is TWO-layered (ARCH §9):
//   - DB layer: latest diffs.alerted_at via the owner-scoped run join —
//     covers alerts that were successfully delivered (and stamped);
//   - in-memory layer: the ATTEMPT timestamp for this invocation — a failed
//     attempt leaves alerted_at null, and the in-memory stamp prevents
//     hot-looping a dead channel within one invocation.
//
// Channel order: email → webhook. A skipped channel (missing-config) falls
// through; a failed channel also falls through (per-channel fallback); the
// FIRST success stamps alerted_at/alert_channel and stops. alerted_at /
// alert_channel are written ONLY on success.
//
// This module NEVER throws into the cron loop (same containment as the
// channels themselves) — a decision failure returns { alerted: false }.

export const ALERT_DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000;
/** ≤10 alert sends per invocation (D6; ARCH §4.4). */
export const ALERT_MAX_SENDS_PER_INVOCATION = 10;

const logger = createLogger({ requestId: "alerts" });

export type AlertChannelFn = (payload: AlertPayload) => Promise<AlertSendResult>;

export interface AlertChannels {
  email: AlertChannelFn;
  webhook: AlertChannelFn;
}

/** The production channel pair (env-gated; each self-skips when unconfigured). */
export function defaultAlertChannels(): AlertChannels {
  return {
    email: (payload) => sendEmailAlert({ payload }),
    webhook: (payload) => sendWebhookAlert({ payload }),
  };
}

/**
 * Per-invocation alert budget + in-memory attempt map. ONE instance per cron
 * invocation (created by the pipeline); the send cap is shared across all
 * monitors of the invocation (D6).
 */
export interface AlertInvocationState {
  /** Successful sends remaining in this invocation. */
  remaining: number;
  /** monitorId → last attempt instant (in-memory dedup layer). */
  attempts: Map<string, Date>;
}

export function newAlertInvocationState(
  maxSends: number = ALERT_MAX_SENDS_PER_INVOCATION,
): AlertInvocationState {
  return { remaining: maxSends, attempts: new Map() };
}

export interface DecideAlertOptions {
  db: Db;
  /** Owner id — scopes the dedup query (SEC-04). */
  userId: string;
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  runId: string;
  diffId: string;
  /** Measured ratio (null = baseline/undecodable — never alerts). */
  ratio: number | null;
  thresholdPct: number;
  /** Raw vision text; sanitized + capped by the payload builder. */
  visionSummary: string | null;
  state: AlertInvocationState;
  /** Channel pair override (tests); default `defaultAlertChannels()`. */
  channels?: AlertChannels;
  now?: Date;
  /** Dedup window override (tests); default 6 h. */
  dedupWindowMs?: number;
}

export type AlertDecision =
  | { alerted: true; channel: AlertChannel; reason: string }
  | { alerted: false; channel: null; reason: string };

/**
 * Decide and, when every gate passes, deliver the alert through the channels.
 * Never throws. The decision is recorded on the diff row ONLY on a
 * successful send (alerted_at/alert_channel; failures leave them null).
 */
export async function decideAlert(options: DecideAlertOptions): Promise<AlertDecision> {
  try {
    return await decideAlertInner(options);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown alert failure";
    logger.warn("alert decision failed", { monitorId: options.monitorId, reason });
    return { alerted: false, channel: null, reason };
  }
}

async function decideAlertInner(options: DecideAlertOptions): Promise<AlertDecision> {
  const now = options.now ?? new Date();
  const dedupWindowMs = options.dedupWindowMs ?? ALERT_DEDUP_WINDOW_MS;

  // 1. threshold — strictly greater (equal never alerts; null never alerts)
  if (options.ratio === null || !(options.ratio > options.thresholdPct)) {
    return { alerted: false, channel: null, reason: "not-above-threshold" };
  }

  // 2. per-invocation send cap (D6)
  if (options.state.remaining <= 0) {
    return { alerted: false, channel: null, reason: "invocation-cap" };
  }

  // 3. dedup — the more recent of the DB stamp and this invocation's attempt
  const lastAttempt = options.state.attempts.get(options.monitorId) ?? null;
  const lastAlertedAt = await getLatestAlertedAtForMonitor(options.db, options.monitorId, options.userId);
  const mostRecent =
    lastAttempt !== null && (lastAlertedAt === null || lastAttempt.getTime() > lastAlertedAt.getTime())
      ? lastAttempt
      : lastAlertedAt;
  if (mostRecent !== null && now.getTime() - mostRecent.getTime() < dedupWindowMs) {
    return { alerted: false, channel: null, reason: "dedup-window" };
  }

  // 4. share URL only when a share row exists (SEC-06 payload hygiene)
  const share = await getShareForDiff(options.db, options.diffId);
  const shareUrl = share === null ? null : `${getAppUrl()}/d/${share.slug}`;

  const payload = buildAlertPayload({
    monitorId: options.monitorId,
    monitorName: options.monitorName,
    monitorUrl: options.monitorUrl,
    runId: options.runId,
    diffId: options.diffId,
    pixelRatio: options.ratio,
    thresholdPct: options.thresholdPct,
    visionSummary: options.visionSummary,
    shareUrl,
    occurredAt: now,
  });

  const channels = options.channels ?? defaultAlertChannels();
  const ordered: Array<{ id: AlertChannel; run: AlertChannelFn }> = [
    { id: "email", run: channels.email },
    { id: "webhook", run: channels.webhook },
  ];

  let lastFailure: string | null = null;
  for (const channel of ordered) {
    const result = await channel.run(payload);
    if (result.status === "sent") {
      // success stamp BEFORE the budget decrement (alerted_at is the dedup
      // source of truth for the next invocation)
      await markDiffAlerted(options.db, options.diffId, channel.id, now);
      options.state.remaining -= 1;
      options.state.attempts.set(options.monitorId, now);
      logger.info("alert delivered", {
        monitorId: options.monitorId,
        channel: channel.id,
        diffId: options.diffId,
      });
      return { alerted: true, channel: channel.id, reason: `alerted via ${channel.id}` };
    }
    if (isAlertAttempt(result)) {
      // failed attempt — record it so this invocation never hot-loops
      options.state.attempts.set(options.monitorId, now);
      lastFailure = `${channel.id}: ${result.reason}`;
      logger.warn("alert channel failed", { monitorId: options.monitorId, channel: channel.id, reason: result.reason });
    }
    // skipped (missing-config) → fall through to the next channel for free
  }

  return {
    alerted: false,
    channel: null,
    reason: lastFailure ?? "no channel configured",
  };
}
