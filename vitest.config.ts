import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    include: [
      "tests/unit/**/*.test.ts",
      "tests/integration/**/*.test.ts",
      "tests/components/**/*.test.{ts,tsx}",
    ],
    setupFiles: ["tests/helpers/setup-node.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
    // e2e (tests/e2e) is intentionally excluded — local-only playwright suite (T33).
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // secrets.ts imports "server-only" (a Next build-time guard). In vitest
      // the package's default export throws, so tests resolve it to a stub;
      // the guard itself is enforced by the Next compiler for client bundles.
      "server-only": fileURLToPath(
        new URL("./tests/helpers/server-only-stub.ts", import.meta.url),
      ),
    },
  },
});
