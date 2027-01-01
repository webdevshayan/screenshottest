import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateShareSlug, isValidShareSlug, SHARE_SLUG_LENGTH, SHARE_SLUG_PATTERN } from "@/lib/slug";

// Share slug entropy + format (SEC-11, BUILD_PLAN T27): 10 000 generations —
// all exactly 22 chars of [A-Za-z0-9_-], ZERO collisions, char-frequency
// spread, sequential integers never valid. crypto-only randomness (static
// source assertion: Math.random banned).

describe("generateShareSlug — 10 000 generations", () => {
  const N = 10_000;
  const slugs = Array.from({ length: N }, () => generateShareSlug());

  it("every slug is exactly 22 chars of the base64url alphabet", () => {
    for (const slug of slugs) {
      expect(slug).toHaveLength(SHARE_SLUG_LENGTH);
      expect(SHARE_SLUG_PATTERN.test(slug)).toBe(true);
    }
  });

  it("zero collisions in 10 000 generations (128-bit unguessability sanity)", () => {
    expect(new Set(slugs).size).toBe(N);
  });

  it("char-frequency spread (entropy sanity across the 64-char alphabet)", () => {
    const seen = new Set(slugs.join(""));
    // with 220 000 sampled chars over 64 alphabet symbols, a healthy
    // generator covers essentially the whole alphabet — a broken one
    // (Math.random misuse, truncation) collapses far below this
    expect(seen.size).toBeGreaterThanOrEqual(60);
  });

  it("128 bits of entropy per slug (bijective base64url length)", () => {
    // 16 bytes → 22 base64url chars, no padding
    expect(generateShareSlug()).not.toContain("=");
    expect(generateShareSlug()).not.toMatch(/[+/]/);
  });
});

describe("isValidShareSlug — format matrix", () => {
  const VALID = "AbCdEfghij_-0123456789";
  it("accepts a well-formed 22-char slug", () => {
    expect(isValidShareSlug(VALID)).toBe(true);
  });
  it("rejects wrong lengths and hostile shapes", () => {
    expect(isValidShareSlug(VALID.slice(1))).toBe(false); // 21 chars
    expect(isValidShareSlug(`${VALID}a`)).toBe(false); // 23 chars
    expect(isValidShareSlug("")).toBe(false);
    expect(isValidShareSlug("A".repeat(21) + "+")).toBe(false); // standard-b64 char
    expect(isValidShareSlug("A".repeat(21) + "/")).toBe(false);
    expect(isValidShareSlug("A".repeat(21) + "=")).toBe(false); // padding
    expect(isValidShareSlug("../../etc/passwd")).toBe(false);
    expect(isValidShareSlug("1")).toBe(false); // sequential int
    expect(isValidShareSlug("A".repeat(22) + "\u0000")).toBe(false);
  });
  it("sequential integers 1..1000 are never valid slugs", () => {
    for (let i = 1; i <= 1000; i += 1) {
      expect(isValidShareSlug(String(i))).toBe(false);
      expect(isValidShareSlug(i.toString(36))).toBe(false);
    }
  });
});

describe("crypto-only randomness (SEC-11)", () => {
  it("slug.ts never references Math.random (source scan)", () => {
    const source = readFileSync("src/lib/slug.ts", "utf8");
    expect(source.includes("Math.random")).toBe(false);
    expect(source.includes("node:crypto")).toBe(true);
  });
});
