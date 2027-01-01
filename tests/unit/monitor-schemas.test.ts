import { describe, expect, it } from "vitest";
import {
  MonitorCreateSchema,
  MonitorUpdateSchema,
  firstIssueMessage,
  isBlockedHostname,
  isUuidShape,
} from "@/schemas/monitor";
import { isValidScheduleCron, parseScheduleInput } from "@/schemas/schedule-input";

const VALID_BASE = {
  url: "https://example.com",
  viewportW: 1280,
  viewportH: 720,
  scheduleCron: "0 3 * * *",
  thresholdPct: 2,
};

describe("monitor create — hostile URL matrix", () => {
  const hostile: Array<[string, string]> = [
    ["javascript:alert(1)", "javascript scheme"],
    ["data:text/html,<h1>x</h1>", "data scheme"],
    ["ftp://files.example.com/x", "ftp scheme"],
    ["file:///etc/passwd", "file scheme"],
    ["ws://example.com", "ws scheme"],
    ["https://localhost", "localhost literal"],
    ["http://localhost:8080", "localhost with port"],
    ["https://sub.localhost", "localhost subdomain"],
    ["https://dashboard.local", "*.local"],
    ["https://metadata.google.internal", "gcp metadata"],
    ["https://metadata.google.com", "metadata prefix"],
    ["not a url", "not a url"],
    ["https://exa mple.com", "space in host"],
    ["https://exa..mple.com", "dot-dot host"],
    ["", "empty"],
    ["https://[::1]/", "bracketed ipv6 (host syntax)"],
  ];
  for (const [url, label] of hostile) {
    it(`rejects ${label}`, () => {
      const result = MonitorCreateSchema.safeParse({ ...VALID_BASE, url });
      expect(result.success, label).toBe(false);
    });
  }

  it("error messages never echo the input value", () => {
    const result = MonitorCreateSchema.safeParse({
      ...VALID_BASE,
      url: "javascript:super-secret-payload",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const msg = firstIssueMessage(result.error);
      expect(msg).not.toContain("super-secret-payload");
    }
  });

  it("accepts http and https with syntactically valid hosts", () => {
    for (const url of ["https://example.com", "http://127.0.0.1:8080/app", "https://sub.example.co.uk"]) {
      const result = MonitorCreateSchema.safeParse({ ...VALID_BASE, url });
      expect(result.success, url).toBe(true);
    }
  });

  it("rejects private IP literals at the SSRF hook, allowlist honors exact hosts", async () => {
    const { validateTarget } = await import("@/lib/ssrf");
    expect((await validateTarget("http://169.254.169.254/latest/meta-data")).ok).toBe(false);
    expect((await validateTarget("http://10.0.0.5")).ok).toBe(false);
    expect((await validateTarget("http://127.0.0.1:9")).ok).toBe(false);
    expect((await validateTarget("http://127.0.0.1", { allowlistHosts: ["127.0.0.1"] })).ok).toBe(true);
    // allowlist never bypasses the scheme gate
    expect(
      (await validateTarget("javascript:alert(1)", { allowlistHosts: ["127.0.0.1"] })).ok,
    ).toBe(false);
    expect((await validateTarget("ftp://127.0.0.1")).ok).toBe(false);
  });

  it("isBlockedHostname covers the literal matrix", () => {
    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("foo.local")).toBe(true);
    expect(isBlockedHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedHostname("metadata")).toBe(true);
    expect(isBlockedHostname("example.com")).toBe(false);
    expect(isBlockedHostname("127.0.0.1")).toBe(false); // IP literals → SSRF layer
  });
});

describe("monitor create — numbers, name, defaults", () => {
  it("viewport bounds: 319/3841 rejected, 320/3840 accepted, non-int rejected", () => {
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, viewportW: 319 }).success).toBe(false);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, viewportW: 3841 }).success).toBe(false);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, viewportH: 720.5 }).success).toBe(false);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, viewportW: 320, viewportH: 3840 }).success).toBe(true);
  });

  it("threshold: 0 and 100.5 rejected, 0.1 and 100 accepted (strict alerting above)", () => {
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, thresholdPct: 0 }).success).toBe(false);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, thresholdPct: 100.5 }).success).toBe(false);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, thresholdPct: 0.1 }).success).toBe(true);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, thresholdPct: 100 }).success).toBe(true);
    expect(MonitorCreateSchema.safeParse({ ...VALID_BASE, thresholdPct: "2" }).success).toBe(false);
  });

  it("name defaults to the hostname and is capped at 80 chars", () => {
    const parsed = MonitorCreateSchema.parse({ ...VALID_BASE });
    expect(parsed.name).toBe("example.com");
    const named = MonitorCreateSchema.parse({ ...VALID_BASE, name: "  My Site  " });
    expect(named.name).toBe("My Site");
    expect(
      MonitorCreateSchema.safeParse({ ...VALID_BASE, name: "x".repeat(81) }).success,
    ).toBe(false);
    expect(
      MonitorCreateSchema.safeParse({ ...VALID_BASE, name: "x".repeat(80) }).success,
    ).toBe(true);
  });

  it("strips unknown and prototype-pollution keys", () => {
    const input = {
      ...VALID_BASE,
      "__proto__": { isAdmin: true },
      "constructor": { isAdmin: true },
      isAdmin: true,
      extra: "stripped",
    } as unknown as Record<string, unknown>;
    const parsed = MonitorCreateSchema.parse(input);
    expect(Object.keys(parsed).sort()).toEqual(
      ["name", "scheduleCron", "thresholdPct", "url", "viewportH", "viewportW"],
    );
    expect((parsed as unknown as Record<string, unknown>)["isAdmin"]).toBeUndefined();
  });

  it("rejects 1 MB strings on bounded fields", () => {
    expect(
      MonitorCreateSchema.safeParse({ ...VALID_BASE, name: "x".repeat(1_000_000) }).success,
    ).toBe(false);
    expect(
      MonitorCreateSchema.safeParse({ ...VALID_BASE, url: `https://example.com/${"a".repeat(1_000_000)}` }).success,
    ).toBe(false);
  });
});

describe("schedule — restricted 5-field cron grammar", () => {
  const valid = [
    "0 3 * * *",
    "*/15 * * * *",
    "30 2 1 * *",
    "0 9 * * 1-5",
    "0 3 * * 7",
    "5-45/10 * * * *",
    "0 3 * * 0",
  ];
  for (const expr of valid) {
    it(`accepts ${expr}`, () => {
      expect(isValidScheduleCron(expr)).toBe(true);
    });
  }

  const invalid: Array<[string, string]> = [
    ["0 3 * * * *", "6 fields"],
    ["0 3 * * * extra", "7 fields"],
    ["@daily", "macro"],
    ["bogus", "not cron"],
    ["*/0 * * * *", "step 0"],
    ["0 0 * * 5-1", "reversed range"],
    ["60 * * * *", "minute 60"],
    ["* 24 * * *", "hour 24"],
    ["0 3 * 13 *", "month 13"],
    ["0 3 32 * *", "dom 32"],
    ["0 3 * * 8", "dow 8"],
    ["0 3", "too few fields"],
    ["0 3 * * * /2", "stray step"],
    ["0-3-5 * * * *", "malformed range"],
  ];
  for (const [expr, label] of invalid) {
    it(`rejects ${label} (${expr})`, () => {
      expect(isValidScheduleCron(expr), expr).toBe(false);
    });
  }

  it("accepts the daily alias at input and maps it to 0 3 * * *", () => {
    const parsed = MonitorCreateSchema.parse({ ...VALID_BASE, scheduleCron: "daily" });
    expect(parsed.scheduleCron).toBe("0 3 * * *");
    expect(parseScheduleInput("DAILY")?.source).toBe("0 3 * * *");
  });
});

describe("monitor update schema", () => {
  it("accepts partial updates with exact status enum", () => {
    expect(MonitorUpdateSchema.safeParse({ status: "paused" }).success).toBe(true);
    expect(MonitorUpdateSchema.safeParse({ status: "running" }).success).toBe(false);
    expect(MonitorUpdateSchema.safeParse({ name: "New name", thresholdPct: 5 }).success).toBe(true);
  });

  it("baselineRunId accepts UUID shape or null (unpin), rejects garbage", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(MonitorUpdateSchema.safeParse({ baselineRunId: uuid }).success).toBe(true);
    expect(MonitorUpdateSchema.safeParse({ baselineRunId: null }).success).toBe(true);
    expect(MonitorUpdateSchema.safeParse({ baselineRunId: "not-a-uuid" }).success).toBe(false);
    expect(MonitorUpdateSchema.safeParse({ baselineRunId: 123 }).success).toBe(false);
  });

  it("strips unknown keys", () => {
    const parsed = MonitorUpdateSchema.parse({
      name: "n",
      url: "https://evil.example.com",
      userId: "someone-else",
    } as unknown as Record<string, unknown>);
    expect(Object.keys(parsed)).toEqual(["name"]);
  });

  it("isUuidShape guards route ids", () => {
    expect(isUuidShape("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(isUuidShape("../etc/passwd")).toBe(false);
    expect(isUuidShape("")).toBe(false);
  });
});
