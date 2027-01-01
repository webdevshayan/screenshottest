import { Buffer } from "node:buffer";
import { clampSummary } from "./pixel-only";
import { groupThousands } from "./pixel-only";
import type { VisionDiffInput } from "./types";

// Shared pinned-host gateway rules for the remote vision providers
// (ARCHITECTURE §8.2, SEC-02): hardcoded URL per provider file, ONE outbound
// call each, 20 s deadline + caller signal, response streamed with a hard
// 1 MB cap, redirect: "manual" (a pinned host must never redirect).
//
// THE fetch( CALL SITE: `postPinnedJson` below is the ONLY literal fetch call
// in src/lib/vision/**. Each provider file (openai/openrouter/gemini) holds
// exactly ONE call to it with its own pinned URL — the T31 SEC-02 census
// asserts: one `fetch(` literal in this file, one postPinnedJson call per
// provider file, zero other outbound calls.

export const VISION_TIMEOUT_MS = 20_000;
export const MAX_VISION_RESPONSE_BYTES = 1024 * 1024;

export interface PinnedGatewayOptions {
  /** Fully-constructed https URL with the provider's pinned host. */
  url: string;
  /** Auth headers (content-type is set here). Never logged. */
  headers: Record<string, string>;
  /** JSON-serializable request payload (one serialization site). */
  payload: unknown;
  /** Caller signal (the pipeline's watchdog signal). */
  signal: AbortSignal;
  /** Deadline (default 20 000 ms — ARCH §4.4); injectable for tests. */
  timeoutMs?: number;
  /** Response byte cap (default 1 MB); injectable for tests. */
  maxResponseBytes?: number;
}

export type PinnedGatewayResult =
  | { ok: true; bodyText: string }
  | { ok: false; reason: string };

/**
 * POST JSON to a pinned host and return the raw response text (≤ cap bytes).
 * NEVER throws — every failure mode (timeout, abort, non-2xx, redirect,
 * oversize, network) degrades to { ok: false, reason } so a vision failure
 * can never fail the run (D5).
 */
export async function postPinnedJson(options: PinnedGatewayOptions): Promise<PinnedGatewayResult> {
  const timeoutMs = options.timeoutMs ?? VISION_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? MAX_VISION_RESPONSE_BYTES;
  try {
    const response = await fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify(options.payload),
      redirect: "manual",
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!response.ok) {
      return { ok: false, reason: `vision gateway: HTTP ${response.status}` };
    }
    const bodyText = await readCapped(response, maxBytes);
    if (bodyText === null) {
      return { ok: false, reason: "vision gateway: response exceeds the size cap" };
    }
    return { ok: true, bodyText };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return { ok: false, reason: `vision gateway: ${message}` };
  }
}

/** Streamed read with a hard byte cap; null when the cap is exceeded. */
async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) {
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    return buffer.byteLength > maxBytes ? null : new TextDecoder().decode(buffer);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  }
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (const chunk of chunks) {
    parts.push(chunk);
    offset += chunk.byteLength;
  }
  const merged = new Uint8Array(offset);
  offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return new TextDecoder().decode(merged);
}

// ---------------------------------------------------------------------------
// Shared request plumbing (ARCH §8.2): images as base64 data URLs (PNG, ≤1024
// px long edge — the model NEVER receives full-res images or any credential),
// prompt includes the region table and instructs plain-text QA output.

/** Encode PNG bytes as a data URL for multimodal message parts. */
export function pngDataUrl(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

/** Deterministic plain-text prompt shared by all three remote providers. */
export function buildVisionPrompt(input: VisionDiffInput): string {
  const lines: string[] = [
    "You are a visual QA assistant. Attached: the baseline screenshot, the current screenshot, " +
      "and a diff overlay highlighting the changed pixels (red = changed, yellow = anti-aliasing).",
    `The pixel engine measured ${formatPct(input.pixelRatio)}% of pixels differing from the baseline ` +
      `(alert threshold ${formatPct(input.thresholdPct)}%).`,
  ];
  if (input.regions.length > 0) {
    lines.push("Detected change regions, largest first:");
    for (const region of input.regions) {
      lines.push(
        `- region at ${region.positionHint} (${region.w}x${region.h}): ` +
          `${groupThousands(region.changedPx)} changed px`,
      );
    }
  } else {
    lines.push("The pixel engine detected no change regions.");
  }
  if (input.pageHeightChangedPx !== undefined && input.pageHeightChangedPx !== 0) {
    lines.push(`The page height changed by ${input.pageHeightChangedPx} px.`);
  }
  lines.push(
    "Describe the visible visual changes for a QA report, anchoring to the region hints above. " +
      "Plain text only: no markdown syntax, no HTML, no lists markup. At most 2000 characters. " +
      "If nothing visibly changed, say so.",
  );
  return lines.join("\n");
}

function formatPct(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Cap a provider summary to the interface limit (same marker as pixel-only). */
export const capProviderSummary = clampSummary;
