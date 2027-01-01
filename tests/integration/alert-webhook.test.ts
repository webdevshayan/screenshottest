import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../helpers/msw-server";
import { buildAlertPayload } from "@/lib/alerts/payload";
import { sendWebhookAlert, WEBHOOK_TIMEOUT_MS } from "@/lib/alerts/webhook";
import type { SsrfResolver } from "@/lib/ssrf";

// Webhook alert channel (BUILD_PLAN T22, SEC-01/SEC-06): msw matrix — happy
// POST, SSRF block with ZERO requests, timeout, 5xx, oversize response,
// missing-config skip. The webhook URL is user-influenced config and must go
// through the SAME SSRF guard as capture (assertPublicEndpoint).

const WEBHOOK_URL = "https://hook.example.test/hook";
const PUBLIC_DNS: SsrfResolver = async () => [{ address: "93.184.216.34", family: 4 }];

function makePayload() {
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
  });
}

/**
 * Catch-all recorder: every HTTP request that leaves the module is recorded.
 * SSRF-blocked deliveries must make ZERO requests — asserted via requests
 * array length 0 (belt and braces with the onUnhandledFrame:"error" policy).
 */
function recordAll(requests: URL[]): void {
  server.use(
    http.all("*", (info) => {
      requests.push(new URL(info.request.url));
      return HttpResponse.json({ ok: true }, { status: 200 });
    }),
  );
}

describe("sendWebhookAlert — happy path", () => {
  it("POSTs the uniform payload as JSON and reports sent", async () => {
    let seenMethod = "";
    let seenUrl = "";
    let seenBody: unknown = null;
    let seenContentType = "";
    server.use(
      http.post(WEBHOOK_URL, async (info) => {
        seenMethod = info.request.method;
        seenUrl = info.request.url;
        seenContentType = info.request.headers.get("content-type") ?? "";
        seenBody = (await info.request.json()) as unknown;
        return HttpResponse.json({ ok: true }, { status: 200 });
      }),
    );
    const payload = makePayload();
    const result = await sendWebhookAlert({ payload, url: WEBHOOK_URL, resolve: PUBLIC_DNS });
    expect(result).toEqual({ status: "sent" });
    expect(seenMethod).toBe("POST");
    expect(seenUrl).toBe(WEBHOOK_URL);
    expect(seenContentType).toBe("application/json");
    expect(seenBody).toEqual(payload);
    const serialized = JSON.stringify(seenBody);
    expect(serialized).not.toContain("shots/");
    expect(serialized).not.toContain("/api/storage/");
    expect(serialized).not.toMatch(/Bearer\s+\S+/);
  });
});

describe("sendWebhookAlert — SSRF gate (SEC-01: same guard as capture)", () => {
  const BLOCKED: Array<[string, string]> = [
    ["http://169.254.169.254/latest/meta-data", "https-only"],
    ["http://127.0.0.1:8080/hook", "https-only"],
    ["https://169.254.169.254/hook", "metadata IP literal"],
    ["https://127.0.0.1/hook", "loopback literal"],
    ["https://10.0.0.5/hook", "private v4 range"],
    ["https://172.16.0.9/hook", "private v4 range"],
    ["https://192.168.1.1/hook", "private v4 range"],
    ["https://[::1]/hook", "IPv6 loopback"],
    ["https://[::ffff:10.0.0.1]/hook", "IPv4-mapped"],
    ["https://metadata.google.internal/hook", "metadata hostname"],
    ["https://localhost/hook", "localhost literal"],
    ["https://车间.local/hook", ".local literal"],
    ["file:///etc/passwd", "scheme gate"],
    ["data:text/html,hi", "scheme gate"],
    ["not a url at all", "malformed"],
  ];

  for (const [url, label] of BLOCKED) {
    it(`blocks ${label} (${url}) with zero network requests`, async () => {
      const requests: URL[] = [];
      recordAll(requests);
      const result = await sendWebhookAlert({ payload: makePayload(), url });
      expect(result.status).toBe("failed");
      if (result.status === "failed") {
        expect(result.reason).toContain("SSRF guard");
      }
      expect(requests).toHaveLength(0);
    });
  }

  it("blocks a hostname that resolves to a private address (synthetic DNS)", async () => {
    const requests: URL[] = [];
    recordAll(requests);
    const privateDns: SsrfResolver = async () => [{ address: "192.168.0.14", family: 4 }];
    const result = await sendWebhookAlert({
      payload: makePayload(),
      url: "https://rebind.example.test/hook",
      resolve: privateDns,
    });
    expect(result.status).toBe("failed");
    expect(requests).toHaveLength(0);
  });
});

describe("sendWebhookAlert — failure modes never throw", () => {
  it("timeout → failed (deadline respected)", async () => {
    server.use(
      http.post(WEBHOOK_URL, async () => {
        await new Promise((r) => setTimeout(r, 300));
        return HttpResponse.json({ ok: true });
      }),
    );
    const result = await sendWebhookAlert({
      payload: makePayload(),
      url: WEBHOOK_URL,
      resolve: PUBLIC_DNS,
      timeoutMs: 50,
    });
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.reason).toContain("webhook delivery failed");
    }
  });

  it("HTTP 500 → failed", async () => {
    server.use(http.post(WEBHOOK_URL, () => HttpResponse.text("boom", { status: 500 })));
    const result = await sendWebhookAlert({
      payload: makePayload(),
      url: WEBHOOK_URL,
      resolve: PUBLIC_DNS,
    });
    expect(result).toEqual({ status: "failed", reason: "webhook responded HTTP 500" });
  });

  it("redirect response → failed (never followed)", async () => {
    server.use(
      http.post(WEBHOOK_URL, () =>
        new HttpResponse(null, { status: 302, headers: { location: "https://elsewhere.example.test/x" } }),
      ),
    );
    const result = await sendWebhookAlert({
      payload: makePayload(),
      url: WEBHOOK_URL,
      resolve: PUBLIC_DNS,
    });
    expect(result).toEqual({ status: "failed", reason: "webhook responded with a redirect (not followed)" });
  });

  it("oversize response (declared + streamed) → failed at the 64 KB cap", async () => {
    const big = "x".repeat(64 * 1024 + 1);
    server.use(
      http.post(WEBHOOK_URL, () =>
        HttpResponse.text(big, {
          status: 200,
          headers: { "content-length": String(big.length) },
        }),
      ),
    );
    const result = await sendWebhookAlert({
      payload: makePayload(),
      url: WEBHOOK_URL,
      resolve: PUBLIC_DNS,
    });
    expect(result).toEqual({ status: "failed", reason: "webhook response exceeds the size cap" });
  });

  it("network error → failed with rule-describing reason", async () => {
    server.use(
      http.post(WEBHOOK_URL, () => HttpResponse.error()),
    );
    const result = await sendWebhookAlert({
      payload: makePayload(),
      url: WEBHOOK_URL,
      resolve: PUBLIC_DNS,
    });
    expect(result.status).toBe("failed");
  });
});

describe("sendWebhookAlert — config gate", () => {
  it("no URL configured → skipped missing-config (zero requests)", async () => {
    const requests: URL[] = [];
    recordAll(requests);
    const result = await sendWebhookAlert({ payload: makePayload(), url: undefined });
    expect(result).toEqual({ status: "skipped", reason: "missing-config" });
    expect(requests).toHaveLength(0);
  });

  it("empty URL configured → skipped missing-config", async () => {
    const result = await sendWebhookAlert({ payload: makePayload(), url: "" });
    expect(result).toEqual({ status: "skipped", reason: "missing-config" });
  });

  it("default 10 s deadline constant matches ARCH §4.4", () => {
    expect(WEBHOOK_TIMEOUT_MS).toBe(10_000);
  });
});
