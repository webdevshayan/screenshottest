import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function readJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(path.join(repoRoot, relativePath), "utf8"));
}

// Restricted 5-field cron field grammar (BUILD_PLAN T01 / ARCH §4.3 shape).
const CRON_FIELD = /^(\*|\d+|\d+-\d+|\*\/\d+|\d+-\d+\/\d+)$/;

function isValidCronSchedule(schedule: string): boolean {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((f) => CRON_FIELD.test(f));
}

describe("scaffold", () => {
  it("tsconfig uses strict mode with noUncheckedIndexedAccess", () => {
    const tsconfig = readJson("tsconfig.json") as {
      compilerOptions?: Record<string, unknown>;
    };
    expect(tsconfig.compilerOptions?.["strict"]).toBe(true);
    expect(tsconfig.compilerOptions?.["noUncheckedIndexedAccess"]).toBe(true);
  });

  it("package.json is a module with exact-pinned dependencies", () => {
    const pkg = readJson("package.json") as {
      type?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.type).toBe("module");
    for (const deps of [pkg.dependencies ?? {}, pkg.devDependencies ?? {}]) {
      for (const [name, version] of Object.entries(deps)) {
        // exact pins only (no ranges) — SEC-14; the postcss override is exempt
        expect(version, `${name}@${version}`).toMatch(/^\d+\.\d+\.\d+$/);
      }
    }
  });

  it("vercel.json defines two valid daily crons for /api/cron/run", () => {
    const vercel = readJson("vercel.json") as {
      crons?: Array<{ path?: string; schedule?: string }>;
    };
    const crons = vercel.crons;
    expect(Array.isArray(crons)).toBe(true);
    expect(crons?.length).toBe(2);
    for (const cron of crons ?? []) {
      expect(cron.path).toBe("/api/cron/run");
      expect(typeof cron.schedule).toBe("string");
      expect(isValidCronSchedule(cron.schedule ?? "")).toBe(true);
      // ≥1 fire per day: the daily-cron shape is "m h * * *" with one h value.
      expect((cron.schedule ?? "").split(/\s+/).slice(2)).toEqual([
        "*",
        "*",
        "*",
      ]);
    }
    // orchestrator ruling: two daily Hobby entries at 03:00 / 15:00 UTC
    const schedules = (crons ?? []).map((c) => c.schedule).sort();
    expect(schedules).toEqual(["0 15 * * *", "0 3 * * *"]);
  });
});
