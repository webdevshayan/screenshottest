import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function readJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf8"));
}

function read(relativePath: string): string {
  return readFileSync(path.join(root, relativePath), "utf8");
}

// ARCHITECTURE §14 dependency manifest — the allowlist must cover every
// package listed there (packages land in package.json incrementally per
// build phase; the allowlist is the complete manifest).
const ARCH14_RUNTIME: Record<string, string> = {
  next: "15.5.31",
  react: "19.3.1",
  "react-dom": "19.3.1",
  "@libsql/client": "0.18.0",
  "drizzle-orm": "0.45.4",
  zod: "4.6.7",
  tailwindcss: "4.3.5",
  "@tailwindcss/postcss": "4.3.5",
  "playwright-core": "1.57.0",
  "@sparticuz/chromium": "143.0.4",
  "@vercel/blob": "2.9.0",
  pixelmatch: "8.0.0",
  pngjs: "7.0.0",
  bcryptjs: "3.0.3",
  "server-only": "0.0.1",
};

const ARCH14_DEV: Record<string, string> = {
  typescript: "5.9.3",
  vitest: "5.1.2",
  "@testing-library/react": "16.3.3",
  "@testing-library/jest-dom": "8.0.0",
  "@vitejs/plugin-react": "6.4.0",
  jsdom: "31.3.0",
  msw: "3.0.13",
  playwright: "1.57.0",
  "drizzle-kit": "0.31.11",
  eslint: "9.39.5",
  "eslint-config-next": "15.5.31",
  "@eslint/eslintrc": "3.3.7",
  "@types/node": "24.19.5",
  "@types/react": "19.3.4",
  "@types/react-dom": "19.3.0",
};

describe("guards — dep allowlist drift", () => {
  it("allowlist covers every ARCHITECTURE §14 package at the exact pin", () => {
    const allowlist = readJson("scripts/dep-allowlist.json") as {
      runtime: Record<string, string>;
      dev: Record<string, string>;
    };
    for (const [name, version] of Object.entries(ARCH14_RUNTIME)) {
      expect(allowlist.runtime[name], name).toBe(version);
    }
    for (const [name, version] of Object.entries(ARCH14_DEV)) {
      expect(allowlist.dev[name], name).toBe(version);
    }
  });

  it("allowlist is a superset of installed runtime deps with matching pins", () => {
    const pkg = readJson("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allowlist = readJson("scripts/dep-allowlist.json") as {
      runtime: Record<string, string>;
      dev: Record<string, string>;
    };
    for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
      expect(allowlist.runtime[name], `runtime ${name}`).toBe(version);
    }
    for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
      expect(allowlist.dev[name], `dev ${name}`).toBe(version);
    }
  });

  it("no dependency uses a version range (SEC-14)", () => {
    const pkg = readJson("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      overrides?: Record<string, unknown>;
    };
    for (const deps of [pkg.dependencies ?? {}, pkg.devDependencies ?? {}]) {
      for (const [name, version] of Object.entries(deps)) {
        expect(version, `${name}@${version}`).toMatch(/^\d+\.\d+\.\d+$/);
      }
    }
    // the one sanctioned range: the next/postcss override
    expect(JSON.stringify(pkg.overrides)).toContain("^8.5.23");
  });
});

describe("guards — CI workflow shape", () => {
  const ci = () => read(".github/workflows/ci.yml");

  it("pins Node 22 and runs the full gate chain", () => {
    const yml = ci();
    expect(yml).toContain("node-version: 22");
    for (const step of [
      "npm run lint",
      "npm run typecheck",
      "npm test",
      "npm run build",
      "npm audit --omit=dev --audit-level=high",
      "npm run check:no-danger",
      "npm run check:tokens",
      "npm run check:bundle",
      "npm run db:check:drift",
      "npm run sec:check",
      "npm run sec:selftest",
    ]) {
      expect(yml).toContain(step);
    }
  });

  it("CI never runs the browser-dependent e2e suite", () => {
    expect(ci()).not.toContain("test:e2e");
    expect(ci()).not.toContain("playwright test");
  });

  it("guard scripts and the schema-drift file pair exist", () => {
    for (const file of [
      "scripts/check-no-danger.mjs",
      "scripts/check-token-hygiene.mjs",
      "scripts/check-bundle-size.mjs",
      "scripts/check-schema-drift.mjs",
      "scripts/dep-allowlist.json",
      "src/db/bootstrap.ts",
      "drizzle/0000_init.sql",
    ]) {
      expect(existsSync(path.join(root, file)), file).toBe(true);
    }
  });

  it("drizzle migration set is non-empty and referenced by migrate-local", () => {
    const script = read("scripts/migrate-local.mjs");
    expect(script).toContain("drizzle");
    expect(script).toContain("statement-breakpoint");
  });
});

describe("guards — T31 SEC census contracts (source-level mirrors of sec:check)", () => {
  function codeBody(relativePath: string): string {
    // strip pure comment lines the same way sec:check counts do
    return read(relativePath)
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
  }

  function countMatches(relativePath: string, re: RegExp): number {
    return codeBody(relativePath).match(re)?.length ?? 0;
  }

  it("the vision gateway holds THE fetch site; providers make exactly one gateway call each (DEV-20)", () => {
    expect(countMatches("src/lib/vision/gateway.ts", /\bfetch\s*\(/)).toBe(1);
    for (const provider of ["openai", "openrouter", "gemini"]) {
      expect(
        countMatches(`src/lib/vision/${provider}.ts`, /\bfetch\s*\(/),
        `${provider} literal fetch`,
      ).toBe(0);
      expect(
        countMatches(`src/lib/vision/${provider}.ts`, /postPinnedJson\s*\(/),
        `${provider} gateway calls`,
      ).toBe(1);
    }
  });

  it("page.route( lives only in the playwright adapters module (DEV-15)", () => {
    expect(countMatches("src/lib/shot/playwright-page.ts", /page\.route\s*\(/)).toBe(1);
    expect(countMatches("src/lib/shot/capture.ts", /page\.route\s*\(/)).toBe(0);
  });

  it("the Chromium DNS pin is built once and consumed only by the two launchers", () => {
    expect(
      read("src/lib/shot/host-resolver-rules.ts").match(/export function hostResolverRulesArg/),
    ).not.toBeNull();
    expect(codeBody("src/lib/ssrf.ts")).not.toContain("--host-resolver-rules=");
  });

  it("the alert gateways route ONE outbound call through the fetchImpl seam", () => {
    for (const gateway of ["webhook", "email"]) {
      const file = `src/lib/alerts/${gateway}.ts`;
      expect(countMatches(file, /\bfetch\s*\(/), `${gateway} literal fetch`).toBe(0);
      expect(countMatches(file, /await\s+fetchImpl\s*\(/), `${gateway} seam calls`).toBe(1);
      expect(countMatches(file, /\?\?\s*fetch\b/), `${gateway} global default`).toBe(1);
    }
  });

  it("every protected route imports the rate limiter (ARCH §13 matrix)", () => {
    for (const route of [
      "src/app/api/auth/login/route.ts",
      "src/app/api/monitors/route.ts",
      "src/app/api/monitors/[id]/route.ts",
      "src/app/api/monitors/[id]/run/route.ts",
      "src/app/api/monitors/[id]/history/route.ts",
      "src/app/api/shares/route.ts",
    ]) {
      expect(read(route), route).toContain("ratelimit");
    }
  });

  it("the allowlist env name is absent from committed production config files", () => {
    for (const cfg of ["vercel.json", "next.config.ts", "package.json", ".github/workflows/ci.yml"]) {
      expect(read(cfg), cfg).not.toContain("SCREENSHOT_ALLOWLIST_HOSTS");
    }
  });

  it("check-token-hygiene ENV_OWNERS covers the DATA_MODEL §6 secret inventory (SEC-09)", () => {
    const secrets = [
      "ADMIN_PASSWORD",
      "SESSION_SECRET",
      "CRON_SECRET",
      "TURSO_AUTH_TOKEN",
      "BLOB_READ_WRITE_TOKEN",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
      "GEMINI_API_KEY",
      "RESEND_API_KEY",
    ];
    const owners = read("scripts/check-token-hygiene.mjs");
    for (const name of secrets) {
      expect(owners, name).toMatch(new RegExp(`${name}: \\[`));
    }
  });
});
