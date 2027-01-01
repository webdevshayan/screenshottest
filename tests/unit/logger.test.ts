import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createLogger,
  redactForLog,
  scrubString,
} from "@/lib/logger";

function lastConsoleLine(
  spy: ReturnType<typeof vi.spyOn>,
): Record<string, unknown> {
  const calls = spy.mock.calls;
  const last = calls[calls.length - 1];
  return JSON.parse(String(last?.[0])) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logger — redaction matrix", () => {
  it("masks every REDACT_KEY occurrence in nested objects", () => {
    const input = {
      user: { name: "op", password: "hunter2" },
      headers: { Authorization: "Bearer abc.def.ghi", Cookie: "st_session=xyz" },
      apiKey: "sk-test-1234567890abcdef",
      nested: { deep: { apiKey: { stillMasked: true } } },
      safe: "unchanged",
    };
    const out = redactForLog(input) as Record<string, unknown>;
    const user = out["user"] as Record<string, unknown>;
    const headers = out["headers"] as Record<string, unknown>;
    const nested = out["nested"] as Record<string, unknown>;
    const deep = (nested["deep"] as Record<string, unknown>)["apiKey"];
    expect(user["password"]).toBe("[REDACTED]");
    expect(user["name"]).toBe("op");
    expect(headers["Authorization"]).toBe("[REDACTED]");
    expect(headers["Cookie"]).toBe("[REDACTED]");
    expect(out["apiKey"]).toBe("[REDACTED]");
    expect(deep).toBe("[REDACTED]");
    expect(out["safe"]).toBe("unchanged");
    // input object must not be mutated
    expect(
      (input.user as Record<string, unknown>)["password"],
    ).toBe("hunter2");
    expect(input.apiKey).toBe("sk-test-1234567890abcdef");
  });

  it("scrubs key=value and Bearer shapes in strings (messages and data)", () => {
    expect(
      scrubString("login failed with password=hunter2 and token: abc123; retry"),
    ).toBe("login failed with password=[REDACTED] and token: [REDACTED]; retry");
    expect(scrubString("Authorization: Bearer eyJhbGciOi.abc")).toBe(
      "Authorization: Bearer [REDACTED]",
    );
    expect(
      scrubString('POST api key = "supersecret123" rejected'),
    ).toBe("POST api key = [REDACTED] rejected");
    expect(scrubString("nothing sensitive here")).toBe(
      "nothing sensitive here",
    );
  });

  it("masks non-string values under redacted keys", () => {
    const out = redactForLog({
      token: 12345,
      secret: { a: 1 },
      key: ["array"],
      apiKey: null,
      blob_read_write_token: true,
    }) as Record<string, unknown>;
    expect(out["token"]).toBe("[REDACTED]");
    expect(out["secret"]).toBe("[REDACTED]");
    expect(out["key"]).toBe("[REDACTED]");
    expect(out["apiKey"]).toBe("[REDACTED]");
    expect(out["blob_read_write_token"]).toBe("[REDACTED]");
  });

  it("emits JSON lines with ts, level, requestId, scrubbed msg", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logger = createLogger({ requestId: "req-123" });
    logger.warn("login failed", { ip: "1.2.3.4", password: "pw" });
    const line = lastConsoleLine(spy);
    expect(line["level"]).toBe("warn");
    expect(line["requestId"]).toBe("req-123");
    expect(line["msg"]).toBe("login failed");
    const data = line["data"] as Record<string, unknown>;
    expect(data["ip"]).toBe("1.2.3.4");
    expect(data["password"]).toBe("[REDACTED]");
    expect(String(line["ts"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("child loggers keep the bound requestId", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const logger = createLogger({ requestId: "req-1" }).child({});
    logger.info("hello");
    expect(lastConsoleLine(spy)["requestId"]).toBe("req-1");
  });

  it("scrubs a secret-shaped substring embedded in the message itself", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    createLogger({ requestId: "r" }).error(
      "fetch failed: url had token=supersecret inside",
    );
    const line = lastConsoleLine(spy);
    expect(String(line["msg"])).not.toContain("supersecret");
    expect(String(line["msg"])).toContain("token=[REDACTED]");
  });

  it("handles circular structures and errors without throwing", () => {
    const circular: Record<string, unknown> = { name: "op" };
    circular["self"] = circular;
    const out = redactForLog(circular) as Record<string, unknown>;
    expect(out["self"]).toBe("[Circular]");
    const errOut = redactForLog(new Error("boom with password=xyz")) as Record<
      string,
      unknown
    >;
    expect(errOut["message"]).toBe("boom with password=[REDACTED]");
  });
});
