import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // T14: keep the browser binaries out of the bundler — @sparticuz/chromium
  // extracts itself to /tmp at cold start; playwright-core is the serverless
  // launch driver. Full `playwright` stays dev-only (local launcher + E2E).
  serverExternalPackages: ["@sparticuz/chromium", "playwright-core"],
  // Security headers land in T32.
};

export default nextConfig;
