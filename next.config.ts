import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // T14: keep the browser binaries out of the bundler — @sparticuz/chromium
  // extracts itself to /tmp at cold start; playwright-core is the serverless
  // launch driver. Full `playwright` stays dev-only (local launcher + E2E).
  serverExternalPackages: ["@sparticuz/chromium", "playwright-core"],
  // Security headers (T32, SEC-13): CSP-lite posture — frame-ancestors 'none'
  // is delivered via X-Frame-Options: DENY (supported everywhere, no CSP
  // report-uri surface in v1); the source "/:path*" covers page AND /api/*
  // responses (Next matches /api/... under the same pattern). The runtime
  // emission proof (page + API responses) is asserted by the T33 E2E smoke;
  // the config contract is asserted by tests/integration/security-headers.test.ts.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
