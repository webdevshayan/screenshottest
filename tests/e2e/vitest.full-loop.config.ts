import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// LOCAL-ONLY config for the T33 full-loop smoke (real Chromium + next start).
// NOT part of `npm test` (the main vitest include list never sees tests/e2e)
// and NOT in CI — CI runs zero browsers per the design. Run:
//   npm run test:e2e
// Requires the cached chromium-1200 (~/.cache/ms-playwright) — no download.
// No msw setup: this suite uses REAL network against 127.0.0.1 only.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/e2e/full-loop.spec.ts"],
    testTimeout: 300_000,
    hookTimeout: 600_000,
  },
  resolve: {
    alias: [
      {
        find: /^@\//,
        replacement: `${fileURLToPath(new URL("../../src", import.meta.url))}/`,
      },
    ],
  },
});
