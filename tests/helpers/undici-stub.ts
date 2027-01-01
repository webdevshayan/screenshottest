// Test-only undici stub: @vercel/blob imports { fetch } from "undici"
// (a nested copy the SDK ships), which bypasses msw's globalThis.fetch patch.
// vitest aliases bare "undici" imports to this module, whose fetch forwards to
// globalThis.fetch — the one msw intercepts. The only undici export the SDK
// uses is fetch (verified in @vercel/blob@2.9.0 dist).
export const fetch: typeof globalThis.fetch = (input, init) =>
  globalThis.fetch(input, init);
