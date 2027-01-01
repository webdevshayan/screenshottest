// Global vitest setup, loaded for every test file (vitest.config.ts setupFiles).
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./msw-server";

// Strict network-free policy: any unhandled HTTP request fails the test.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
