import { setupServer } from "msw/node";

// Per-suite msw server (strict network-free policy). Handlers registered
// per test file via server.use(...). Any request NOT covered by a handler
// fails the test (onUnhandledFrame: "error" — the msw 3 rename).
export const server = setupServer();
