import { randomBytes } from "node:crypto";

// Share slugs (ARCHITECTURE §2, SEC-11, BUILD_PLAN T27): 128 bits of
// crypto.randomBytes → base64url → exactly 22 chars of [A-Za-z0-9_-].
// UNGUESSABLE and never sequential/derived — the slug is the ONLY handle for
// a public share. Collision probability ~2⁻⁹⁶; the unique index +
// retry-once in the insert helper (queries.insertShare) is the guard.
// crypto-only randomness (SEC-11 — no pseudo-random fallback; CI census).

export const SHARE_SLUG_LENGTH = 22;

export const SHARE_SLUG_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** True when `slug` is exactly a 22-char base64url slug (never throws). */
export function isValidShareSlug(slug: string): boolean {
  return SHARE_SLUG_PATTERN.test(slug);
}

/**
 * One fresh unguessable slug: 16 random bytes, base64url-encoded (128 bits
 * of entropy, 22 chars — no `=` padding, no `+`/`/`).
 */
export function generateShareSlug(): string {
  return randomBytes(16).toString("base64url");
}
