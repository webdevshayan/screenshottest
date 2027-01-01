import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// LOCAL-ONLY config for the T15/T16 engine proof (real Chromium, real DNS off,
// local fixture site). NOT part of `npm test` (the main vitest include list
// excludes tests/e2e) and NOT in CI — CI runs zero browsers per the design.
// Run manually: npx vitest run --config tests/e2e/vitest.engine-proof.config.ts

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/e2e/engine-proof.test.ts"],
    testTimeout: 120000,
    hookTimeout: 120000,
    // no msw setupFiles: this proof uses REAL fetch against the local fixture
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
