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
    // These packages must be processed by the vitest module runner (inlined)
    // so tests can mock/alias their internals:
    //   - @vercel/blob: its bare "undici" import hits the resolve.alias below
    //     (it carries a NESTED undici copy — vi.mock from a test file can
    //     never reach it).
    //   - playwright / playwright-core / @sparticuz/chromium: launcher-factory
    //     tests vi.mock them so no real browser ever launches in CI.
    server: {
      deps: { inline: [/@vercel\/blob/, /^playwright$/, /^playwright-core$/, /@sparticuz\/chromium/] },
    },
    // e2e (tests/e2e) is intentionally excluded — local-only playwright suite (T33).
  },
  resolve: {
    alias: [
      {
        find: /^@\//,
        replacement: `${fileURLToPath(new URL("./src", import.meta.url))}/`,
      },
      {
        // secrets.ts imports "server-only" (a Next build-time guard). In vitest
        // the package's default export throws, so tests resolve it to a stub;
        // the guard itself is enforced by the Next compiler for client bundles.
        find: "server-only",
        replacement: fileURLToPath(
          new URL("./tests/helpers/server-only-stub.ts", import.meta.url),
        ),
      },
      {
        // @vercel/blob imports fetch from undici directly, bypassing msw's
        // globalThis patch. Route ALL undici imports (incl. the SDK's nested
        // copy) through a stub that forwards to globalThis.fetch so msw
        // intercepts the SDK's HTTP traffic (network-free blob tests).
        find: /^undici$/,
        replacement: fileURLToPath(
          new URL("./tests/helpers/undici-stub.ts", import.meta.url),
        ),
      },
    ],
  },
});
