import { describe, expect, it } from "vitest";
import {
  isValidStorageKey,
  STORAGE_KEY_PATTERN,
  storageKeyFromSegments,
} from "@/lib/storage/keys";

// Key grammar matrix (DATA_MODEL §4 + SEC-03): two legal shapes only —
// shots/{monitorId}/{runId}.png and diffs/{diffId}.png, UUID-shaped ids.
// Traversal, absolute paths, wrong namespaces and extensions are rejected.

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";
const UUID_B = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";

describe("storage key grammar", () => {
  it("accepts the two producer/consumer key shapes", () => {
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}.png`)).toBe(true);
    expect(isValidStorageKey(`diffs/${UUID_A}.png`)).toBe(true);
  });

  it("accepts UUID-shaped ids with underscores (36 chars, \\w)", () => {
    const id = "a".repeat(36);
    expect(isValidStorageKey(`shots/${id}/${id}.png`)).toBe(true);
    expect(isValidStorageKey(`diffs/${id}.png`)).toBe(true);
  });

  it("rejects traversal attempts", () => {
    expect(isValidStorageKey(`shots/../${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/../${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/..%2f${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`../${UUID_A}.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/....png`)).toBe(false);
  });

  it("rejects absolute keys and separators", () => {
    expect(isValidStorageKey(`/shots/${UUID_A}/${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`shots//${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}.png/`)).toBe(false);
    expect(isValidStorageKey(`shots\\${UUID_A}\\${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey("")).toBe(false);
  });

  it("rejects wrong namespaces and mixed shapes", () => {
    expect(isValidStorageKey(`other/${UUID_A}.png`)).toBe(false);
    expect(isValidStorageKey(`Shots/${UUID_A}/${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`DIFFS/${UUID_A}.png`)).toBe(false);
    // shots must be 3-segment, diffs 2-segment — no cross-shape shortcuts
    expect(isValidStorageKey(`shots/${UUID_A}.png`)).toBe(false);
    expect(isValidStorageKey(`diffs/${UUID_A}/${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}/extra.png`)).toBe(false);
  });

  it("rejects wrong extensions and id lengths", () => {
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}.jpg`)).toBe(false);
    expect(isValidStorageKey(`diffs/${UUID_A}.txt`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/short.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}x.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}-extra.png`)).toBe(false);
    expect(isValidStorageKey(`diffs/${UUID_A}x.png`)).toBe(false);
    expect(isValidStorageKey(`diffs/${UUID_A.slice(0, 35)}.png`)).toBe(false);
  });

  it("rejects whitespace, null bytes and scheme-ish keys", () => {
    expect(isValidStorageKey(`shots/${UUID_A}/ ${UUID_B}.png`)).toBe(false);
    expect(isValidStorageKey(`shots/${UUID_A}/${UUID_B}.png\n`)).toBe(false);
    expect(isValidStorageKey(`file:///etc/passwd`)).toBe(false);
    expect(isValidStorageKey(`https://attacker.test/${UUID_A}.png`)).toBe(false);
  });

  it("single-sourced pattern constant is exported for guard scripts", () => {
    expect(STORAGE_KEY_PATTERN.source).toContain("shots");
    expect(STORAGE_KEY_PATTERN.source).toContain("diffs");
  });

  it("storageKeyFromSegments joins the catch-all route shape", () => {
    expect(storageKeyFromSegments(["shots", UUID_A, `${UUID_B}.png`])).toBe(
      `shots/${UUID_A}/${UUID_B}.png`,
    );
    expect(storageKeyFromSegments(["diffs", `${UUID_A}.png`])).toBe(
      `diffs/${UUID_A}.png`,
    );
    // traversal arrives as literal segments and must fail the grammar check
    expect(
      isValidStorageKey(storageKeyFromSegments(["shots", "..", `${UUID_B}.png`])),
    ).toBe(false);
    expect(isValidStorageKey(storageKeyFromSegments(["", "etc", "passwd"]))).toBe(
      false,
    );
  });
});
