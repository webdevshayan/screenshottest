import { describe, expect, it } from "vitest";
import {
  ALERT_PAYLOAD_EVENT,
  ALERT_VISION_SUMMARY_MAX_CHARS,
  buildAlertPayload,
  isAlertAttempt,
} from "@/lib/alerts/payload";
import type { AlertSendResult } from "@/lib/alerts/payload";

// Alert payload hygiene (SEC-06, BUILD_PLAN T22): fixed allowlist-shaped key
// set, no secret-shaped strings, no storage URLs, vision summary sanitized +
// capped, share URL present ONLY when a share exists. Payload construction is
// an explicit object literal over a typed input (structural — there is no
// spread of untyped input anywhere in payload.ts).

const BASE_INPUT = {
  monitorId: "11111111-2222-4333-8444-555555555555",
  monitorName: "Marketing Site",
  monitorUrl: "https://example.com",
  runId: "99999999-8888-4777-8666-555555555555",
  diffId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  pixelRatio: 3.2,
  thresholdPct: 2,
  visionSummary: "region at top-center (412x96): 8,102 changed px",
  occurredAt: new Date("2027-03-01T03:00:05.000Z"),
  appUrl: "https://screenshottest.example",
};

const ALLOWED_KEYS = new Set([
  "event",
  "monitorId",
  "monitorName",
  "monitorUrl",
  "runId",
  "diffId",
  "pixelRatio",
  "thresholdPct",
  "visionSummary",
  "shareUrl",
  "appUrl",
  "occurredAt",
]);

const SECRET_SHAPES: RegExp[] = [
  /sk-[A-Za-z0-9]{20,}/,
  /gsk_[A-Za-z0-9]{10,}/,
  /re_[A-Za-z0-9]{10,}/,
  /blob_/,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/,
  /st_session=/,
  /SESSION_SECRET/,
  /AUTHORIZATION/i,
];

describe("buildAlertPayload — fixed key set (SEC-06)", () => {
  it("emits exactly the ARCH §9 keys (shareUrl omitted when no share)", () => {
    const payload = buildAlertPayload({ ...BASE_INPUT, shareUrl: null });
    for (const key of Object.keys(payload)) {
      expect(ALLOWED_KEYS.has(key)).toBe(true);
    }
    expect("shareUrl" in payload).toBe(false);
    expect(payload.event).toBe(ALERT_PAYLOAD_EVENT);
    expect(payload.occurredAt).toBe("2027-03-01T03:00:05.000Z");
    expect(payload.appUrl).toBe("https://screenshottest.example");
  });

  it("includes shareUrl only when a share row exists", () => {
    const payload = buildAlertPayload({
      ...BASE_INPUT,
      shareUrl: "https://screenshottest.example/d/AbCdEf_-0123456789ab",
    });
    expect(payload.shareUrl).toBe("https://screenshottest.example/d/AbCdEf_-0123456789ab");
    for (const key of Object.keys(payload)) {
      expect(ALLOWED_KEYS.has(key)).toBe(true);
    }
  });
});

describe("buildAlertPayload — secret/storage hygiene", () => {
  it("carries no storage keys, storage URLs, or session material", () => {
    const payload = buildAlertPayload({
      ...BASE_INPUT,
      shareUrl: "https://screenshottest.example/d/AbCdEf_-0123456789ab",
    });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("shots/");
    expect(serialized).not.toContain("diffs/");
    expect(serialized).not.toContain("/api/storage/");
    expect(serialized).not.toContain("blob.vercel-storage.com");
    for (const shape of SECRET_SHAPES) {
      expect(shape.test(serialized)).toBe(false);
    }
  });

  it("sanitizes hostile vision text (control chars, bidi) before capping", () => {
    const payload = buildAlertPayload({
      ...BASE_INPUT,
      visionSummary: "ok\u0000 hidden\u202Ereversed\u200Bzero",
    });
    expect(payload.visionSummary).toBe("ok hiddenreversedzero");
    expect(payload.visionSummary).not.toMatch(/[\u0000-\u0008\u200B-\u200F\u202A-\u202E]/);
  });
});

describe("buildAlertPayload — vision summary cap (≤500 chars)", () => {
  it("caps a 2000-char vision summary to the payload limit", () => {
    const payload = buildAlertPayload({
      ...BASE_INPUT,
      visionSummary: "x".repeat(2000),
    });
    expect(payload.visionSummary.length).toBe(ALERT_VISION_SUMMARY_MAX_CHARS);
  });

  it("keeps a summary at the boundary untouched", () => {
    const payload = buildAlertPayload({
      ...BASE_INPUT,
      visionSummary: "y".repeat(ALERT_VISION_SUMMARY_MAX_CHARS),
    });
    expect(payload.visionSummary.length).toBe(ALERT_VISION_SUMMARY_MAX_CHARS);
  });

  it("null vision summary → empty string, never undefined", () => {
    const payload = buildAlertPayload({ ...BASE_INPUT, visionSummary: null });
    expect(payload.visionSummary).toBe("");
    expect("visionSummary" in payload).toBe(true);
  });
});

describe("isAlertAttempt (T24 dedup helper)", () => {
  const results: Array<[AlertSendResult, boolean]> = [
    [{ status: "sent" }, true],
    [{ status: "failed", reason: "HTTP 500" }, true],
    [{ status: "skipped", reason: "missing-config" }, false],
  ];
  for (const [result, expected] of results) {
    it(`${result.status} → attempt=${expected}`, () => {
      expect(isAlertAttempt(result)).toBe(expected);
    });
  }
});
