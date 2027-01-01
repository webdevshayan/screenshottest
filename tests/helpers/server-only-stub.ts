// Vitest stub for the "server-only" package.
//
// The real package throws when resolved under the default export condition
// (i.e. inside a Client Component — enforced by the Next compiler at build).
// Vitest has no react-server condition, so tests alias "server-only" here.
export {};
