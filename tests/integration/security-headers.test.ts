import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import nextConfig from "../../next.config";

// T32 security headers (SEC-13): the config contract — X-Frame-Options DENY
// (CSP-lite frame-ancestors 'none'), X-Content-Type-Options nosniff, and
// Referrer-Policy strict-origin-when-cross-origin applied to "/:path*", which
// in Next matches BOTH page routes and /api/* routes.
//
// Honest scope: vitest does not boot a server, so this suite asserts the
// config contract; the RUNTIME emission (an actual page and an actual API
// response carrying the headers) is asserted by the local-only T33 E2E smoke
// against `next start` — the MANUAL/deploy re-check on Vercel remains with
// the orchestrator (SEC-13 release gate).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface HeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

async function headerRules(): Promise<HeaderRule[]> {
  const headersFn = nextConfig.headers;
  if (typeof headersFn !== "function") {
    throw new Error("next.config.ts defines no headers()");
  }
  const result = await headersFn();
  return (result ?? []) as HeaderRule[];
}

describe("security headers — next.config contract", () => {
  it("applies one catch-all rule that covers pages AND /api/*", async () => {
    const rules = await headerRules();
    expect(rules).toHaveLength(1);
    expect(rules[0]!.source).toBe("/:path*");
  });

  it("carries the three SEC-13 headers with exact values", async () => {
    const rules = await headerRules();
    const headers = Object.fromEntries(rules[0]!.headers.map((h) => [h.key, h.value]));
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("the storage route serves bytes with Cache-Control: private, no-store", () => {
    // behavioral proof (valid/expired/tampered tokens) lives in storage-route.test.ts
    const src = readFileSync(
      path.join(root, "src/app/api/storage/[...key]/route.ts"),
      "utf8",
    );
    expect(src).toContain('"cache-control": "private, no-store"');
  });

  it("the session cookie assembly carries the exact flag posture (re-audit)", () => {
    // exact-string assertions live in tests/unit/session.test.ts; this pins
    // the implementation surface the T32 re-audit reviewed
    const src = readFileSync(path.join(root, "src/lib/session.ts"), "utf8");
    expect(src).toContain("HttpOnly; SameSite=Lax");
    expect(src).toContain('; Secure"');
    expect(src).toContain("Max-Age=604800");
  });
});
