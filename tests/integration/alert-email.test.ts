import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../helpers/msw-server";
import { buildAlertPayload } from "@/lib/alerts/payload";
import {
  sendEmailAlert,
  EMAIL_TIMEOUT_MS,
  RESEND_EMAIL_ENDPOINT,
} from "@/lib/alerts/email";

// Resend email channel (BUILD_PLAN T23): msw matrix + the all-of-3 config
// gate. NO RESEND_API_KEY exists in this environment — runtime delivery is
// deferred to deploy (D1 posture); here the channel is verified network-free
// against mocked api.resend.com endpoints.

const ENDPOINT = "https://api.resend.com/emails";
const CONFIG = {
  apiKey: "test-resend-key-0123456789",
  fromEmail: "alerts@screenshottest.example",
  toEmail: "operator@screenshottest.example",
};

function makePayload(overrides: Partial<Parameters<typeof buildAlertPayload>[0]> = {}) {
  return buildAlertPayload({
    monitorId: "11111111-2222-4333-8444-555555555555",
    monitorName: "Marketing Site",
    monitorUrl: "https://example.com",
    runId: "99999999-8888-4777-8666-555555555555",
    diffId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    pixelRatio: 3.2,
    thresholdPct: 2,
    visionSummary: "region at top-center (412x96): 8,102 changed px",
    shareUrl: "https://app.example/d/AbCdEf_-0123456789ab",
    appUrl: "https://app.example",
    occurredAt: new Date("2027-03-01T03:00:05.000Z"),
    ...overrides,
  });
}

interface CapturedEmail {
  url: string;
  method: string;
  authorization: string | null;
  contentType: string | null;
  body: { from: string; to: string; subject: string; text: string };
}

function captureEmail(handler?: (info: { request: Request }) => Response | Promise<Response>): void {
  server.use(
    http.post(ENDPOINT, async (info) => {
      if (handler) {
        return handler(info);
      }
      return HttpResponse.json({ id: "email-1" }, { status: 200 });
    }),
  );
}

async function capture(info: { request: Request }): Promise<CapturedEmail> {
  return {
    url: info.request.url,
    method: info.request.method,
    authorization: info.request.headers.get("authorization"),
    contentType: info.request.headers.get("content-type"),
    body: (await info.request.json()) as CapturedEmail["body"],
  };
}

describe("sendEmailAlert — config gate (all-of-3)", () => {
  const CASES: Array<[string, Partial<typeof CONFIG>]> = [
    ["no key", { apiKey: undefined }],
    ["empty key", { apiKey: "" }],
    ["no from", { fromEmail: undefined }],
    ["no to", { toEmail: undefined }],
    ["nothing configured", { apiKey: undefined, fromEmail: undefined, toEmail: undefined }],
  ];

  for (const [label, missing] of CASES) {
    it(`${label} → skipped missing-config with zero network requests`, async () => {
      let requests = 0;
      server.use(
        http.all("*", () => {
          requests += 1;
          return HttpResponse.json({});
        }),
      );
      const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG, ...missing });
      expect(result).toEqual({ status: "skipped", reason: "missing-config" });
      expect(requests).toBe(0);
    });
  }
});

describe("sendEmailAlert — msw matrix", () => {
  it("happy path: POST to the pinned Resend endpoint with Bearer auth + plain-text template", async () => {
    let captured: CapturedEmail | null = null;
    captureEmail(async (info) => {
      captured = await capture(info);
      return HttpResponse.json({ id: "email-1" }, { status: 200 });
    });
    const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG });
    expect(result).toEqual({ status: "sent" });
    expect(captured).not.toBeNull();
    const email = captured!;
    expect(email.method).toBe("POST");
    expect(email.url).toBe(RESEND_EMAIL_ENDPOINT);
    expect(email.contentType).toBe("application/json");
    expect(email.authorization).toBe(`Bearer ${CONFIG.apiKey}`);
    expect(email.body.from).toBe(CONFIG.fromEmail);
    expect(email.body.to).toBe(CONFIG.toEmail);
    // subject contract: Visual break: {name} ({ratio}% > {threshold}%)
    expect(email.body.subject).toBe("Visual break: Marketing Site (3.2% > 2%)");
    // body contains ratio, threshold, monitor URL — and the share link
    expect(email.body.text).toContain("3.2%");
    expect(email.body.text).toContain("threshold 2%");
    expect(email.body.text).toContain("https://example.com");
    expect(email.body.text).toContain("https://app.example/d/AbCdEf_-0123456789ab");
    // payload hygiene: no storage keys / no secret shapes reach the email
    expect(email.body.text).not.toContain("shots/");
    expect(email.body.text).not.toContain("diffs/");
    expect(email.body.text).not.toContain("/api/storage/");
    expect(email.body.text).not.toMatch(/Bearer\s+\S+/);
  });

  it("share link appears ONLY when the payload carries a share URL", async () => {
    let captured: CapturedEmail | null = null;
    captureEmail(async (info) => {
      captured = await capture(info);
      return HttpResponse.json({ id: "email-2" }, { status: 200 });
    });
    const result = await sendEmailAlert({
      payload: makePayload({ shareUrl: null }),
      ...CONFIG,
    });
    expect(result).toEqual({ status: "sent" });
    expect(captured!.body.text).not.toContain("Share link:");
    expect(captured!.body.text).not.toContain("/d/");
  });

  it("HTTP 401 (bad key) → failed", async () => {
    captureEmail(() => HttpResponse.json({ message: "invalid key" }, { status: 401 }));
    const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG });
    expect(result).toEqual({ status: "failed", reason: "email gateway responded HTTP 401" });
  });

  it("HTTP 500 → failed", async () => {
    captureEmail(() => HttpResponse.text("boom", { status: 500 }));
    const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG });
    expect(result).toEqual({ status: "failed", reason: "email gateway responded HTTP 500" });
  });

  it("redirect response → failed (never followed)", async () => {
    captureEmail(() =>
      new HttpResponse(null, { status: 301, headers: { location: "https://elsewhere.example/x" } }),
    );
    const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG });
    expect(result).toEqual({
      status: "failed",
      reason: "email gateway responded with a redirect (not followed)",
    });
  });

  it("oversize response → failed at the 64 KB cap", async () => {
    const big = "y".repeat(64 * 1024 + 1);
    captureEmail(() =>
      HttpResponse.text(big, { status: 200, headers: { "content-length": String(big.length) } }),
    );
    const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG });
    expect(result).toEqual({ status: "failed", reason: "email gateway response exceeds the size cap" });
  });

  it("timeout → failed (deadline respected)", async () => {
    captureEmail(async () => {
      await new Promise((r) => setTimeout(r, 300));
      return HttpResponse.json({ id: "late" });
    });
    const result = await sendEmailAlert({
      payload: makePayload(),
      ...CONFIG,
      timeoutMs: 50,
    });
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.reason).toContain("email delivery failed");
    }
  });

  it("network error → failed (never throws)", async () => {
    captureEmail(() => HttpResponse.error());
    const result = await sendEmailAlert({ payload: makePayload(), ...CONFIG });
    expect(result.status).toBe("failed");
  });

  it("deadline constant matches the channel family (10 s)", () => {
    expect(EMAIL_TIMEOUT_MS).toBe(10_000);
  });
});

describe("subject formatting matrix", () => {
  it("integer ratios render bare; fractional ratios render one decimal", async () => {
    const subjects: string[] = [];
    captureEmail(async (info) => {
      const email = await capture(info);
      subjects.push(email.body.subject);
      return HttpResponse.json({ id: "s" });
    });
    await sendEmailAlert({ payload: makePayload({ pixelRatio: 3, thresholdPct: 2 }), ...CONFIG });
    await sendEmailAlert({ payload: makePayload({ pixelRatio: 3.25, thresholdPct: 0.5 }), ...CONFIG });
    expect(subjects[0]).toBe("Visual break: Marketing Site (3% > 2%)");
    expect(subjects[1]).toBe("Visual break: Marketing Site (3.3% > 0.5%)");
  });
});
