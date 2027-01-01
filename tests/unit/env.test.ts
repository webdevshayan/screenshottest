import { describe, expect, it } from "vitest";
import {
  getAppEnv,
  getAllowlistHosts,
  isProductionEnv,
} from "@/lib/env";
import {
  getSecrets,
  getAdminPasswordHash,
  verifyAdminPassword,
  SESSION_SECRET_MIN_LENGTH,
} from "@/lib/secrets";

describe("env — operational matrix", () => {
  it("dev/test defaults are documented and applied when unset", () => {
    const env = getAppEnv({ NODE_ENV: "test" });
    expect(env.NEXT_PUBLIC_APP_URL).toBe("http://localhost:3000");
    expect(env.CRON_WALL_BUDGET_S).toBe(280);
    expect(env.CRON_MAX_MONITORS).toBe(10);
    expect(env.LAUNCHER).toBeUndefined();
    expect(env.SCREENSHOT_ALLOWLIST_HOSTS).toBe("");
  });

  it("production requires NEXT_PUBLIC_APP_URL — loud error, no silent default", () => {
    expect(() => getAppEnv({ NODE_ENV: "production" })).toThrow(
      /NEXT_PUBLIC_APP_URL/,
    );
  });

  it("rejects malformed numeric values", () => {
    expect(() =>
      getAppEnv({ NODE_ENV: "test", CRON_MAX_MONITORS: "abc" }),
    ).toThrow(/CRON_MAX_MONITORS/);
    expect(() =>
      getAppEnv({ NODE_ENV: "test", CRON_WALL_BUDGET_S: "5" }),
    ).toThrow(/CRON_WALL_BUDGET_S/);
  });

  it("parses explicit values and the allowlist host list", () => {
    const env = getAppEnv({
      NODE_ENV: "test",
      NEXT_PUBLIC_APP_URL: "https://screenshottest.example.com",
      CRON_MAX_MONITORS: "7",
      SCREENSHOT_ALLOWLIST_HOSTS: " 127.0.0.1, Example.COM ,,",
    });
    expect(env.CRON_MAX_MONITORS).toBe(7);
    expect(getAllowlistHosts(env)).toEqual(["127.0.0.1", "example.com"]);
    expect(getAllowlistHosts(getAppEnv({ NODE_ENV: "test" }))).toEqual([]);
  });

  it("isProductionEnv keys off NODE_ENV only", () => {
    expect(isProductionEnv({ NODE_ENV: "production" })).toBe(true);
    expect(isProductionEnv({ NODE_ENV: "test" })).toBe(false);
    expect(isProductionEnv({})).toBe(false);
  });
});

describe("secrets — single-read module", () => {
  it("dev/test defaults apply when secret vars are unset", () => {
    const s = getSecrets({ NODE_ENV: "test" });
    expect(s.adminPassword).toBe("dev-operator-password");
    expect(s.sessionSecret).toBe("dev-only-session-secret-0123456789abcdef0123456789");
    expect(s.cronSecret).toBe("dev-cron-secret");
    // optional integrations stay off unless explicitly configured
    expect(s.openaiApiKey).toBeUndefined();
    expect(s.openrouterApiKey).toBeUndefined();
    expect(s.geminiApiKey).toBeUndefined();
    expect(s.resendApiKey).toBeUndefined();
    expect(s.alertWebhookUrl).toBeUndefined();
    expect(s.openrouterModel).toBe("google/gemini-2.0-flash-001");
    expect(s.geminiModel).toBe("gemini-2.0-flash");
  });

  it("missing required secrets in production fail loudly at boot, naming the VAR not the value", () => {
    try {
      getSecrets({ NODE_ENV: "production" });
      expect.unreachable("must throw");
    } catch (err) {
      const msg = (err as Error).message;
      for (const name of ["ADMIN_PASSWORD", "SESSION_SECRET", "CRON_SECRET"]) {
        expect(msg).toContain(name);
      }
    }
  });

  it("rejects a set-but-short SESSION_SECRET in every environment", () => {
    const source = { NODE_ENV: "test", SESSION_SECRET: "too-short" };
    expect(() => getSecrets(source)).toThrow(/SESSION_SECRET/);
    expect(() =>
      getSecrets({
        NODE_ENV: "production",
        ADMIN_PASSWORD: "x",
        CRON_SECRET: "x",
        SESSION_SECRET: "a".repeat(31),
      }),
    ).toThrow(new RegExp(`at least ${SESSION_SECRET_MIN_LENGTH}`));
    // boundary: exactly 32 chars is fine
    const ok = getSecrets({
      NODE_ENV: "test",
      SESSION_SECRET: "a".repeat(SESSION_SECRET_MIN_LENGTH),
    });
    expect(ok.sessionSecret).toBe("a".repeat(SESSION_SECRET_MIN_LENGTH));
  });

  it("optional keys are picked up when present", () => {
    const s = getSecrets({
      NODE_ENV: "test",
      OPENROUTER_API_KEY: "sk-openrouter-test",
      OPENROUTER_MODEL: "custom/model",
      GEMINI_MODEL: "gemini-custom",
    });
    expect(s.openrouterApiKey).toBe("sk-openrouter-test");
    expect(s.openrouterModel).toBe("custom/model");
    expect(s.geminiModel).toBe("gemini-custom");
  });

  it("boot-hash cost-10 bcrypt and constant-work compare", async () => {
    const source = {
      NODE_ENV: "test",
      ADMIN_PASSWORD: "correct-horse-battery",
    };
    const hash1 = await getAdminPasswordHash(source);
    const hash2 = await getAdminPasswordHash(source);
    expect(hash1).toBe(hash2); // memoized boot hash
    expect(hash1.startsWith("$2")).toBe(true);
    const t0 = Date.now();
    expect(await verifyAdminPassword("wrong-password", source)).toBe(false);
    expect(await verifyAdminPassword("correct-horse-battery", source)).toBe(true);
    // both paths ran bcrypt (≥ ~40ms at cost 10 even on fast CI boxes)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(40);
  });
});
