import type { AlertPayload } from "./payload";

// Plain-text alert email template (ARCHITECTURE §9, BUILD_PLAN T23). The body
// is rendered FROM the uniform payload only — no secrets, no storage URLs, no
// session material can enter the template because the payload cannot carry
// them (payload.ts constructs from an explicit allowlist literal).
//
// Subject contract: `Visual break: {name} ({ratio}% > {threshold}%)`.

/** Deterministic percent formatting (integers bare, else one decimal). */
function formatPct(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Subject line: `Visual break: {name} ({ratio}% > {threshold}%)`. */
export function alertSubject(monitorName: string, pixelRatio: number, thresholdPct: number): string {
  return `Visual break: ${monitorName} (${formatPct(pixelRatio)}% > ${formatPct(thresholdPct)}%)`;
}

/** Plain-text body rendered from the uniform payload (body = payload text). */
export function alertBodyText(payload: AlertPayload): string {
  const lines: string[] = [
    `A visual break was detected on "${payload.monitorName}".`,
    "",
    `Monitor: ${payload.monitorUrl}`,
    `Measured change: ${formatPct(payload.pixelRatio)}% of pixels differ from the baseline (alert threshold ${formatPct(payload.thresholdPct)}%).`,
    `Run: ${payload.runId}`,
    `Diff: ${payload.diffId}`,
  ];
  if (payload.visionSummary.length > 0) {
    lines.push("", "Vision summary:", payload.visionSummary);
  }
  if (payload.shareUrl !== undefined) {
    lines.push("", `Share link: ${payload.shareUrl}`);
  }
  lines.push("", `Occurred at: ${payload.occurredAt}`, `Sent by ScreenshotTest.ai (${payload.appUrl})`);
  return lines.join("\n");
}
