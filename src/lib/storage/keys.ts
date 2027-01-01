// Storage key grammar (DATA_MODEL §4, SEC-03/SEC-07).
//
// Producer/consumer key shapes (DATA_MODEL §4 table):
//   shots/{monitorId}/{runId}.png   — capture step   (3 segments)
//   diffs/{diffId}.png              — diff step      (2 segments)
//
// DEV-10: DATA_MODEL §4/SEC-03 state the route regex as
// `^(shots|diffs)/[\w-]{36}/[\w-]{36}\.png$` (3 segments), but the §4 key
// table itself produces the 2-segment `diffs/{diffId}.png`. The grammar below
// reconciles the two: per-namespace segment counts, UUID-shaped ids, `.png`
// only — no traversal, no arbitrary key reads.

export const STORAGE_KEY_PATTERN =
  /^(?:shots\/[\w-]{36}\/[\w-]{36}|diffs\/[\w-]{36})\.png$/;

/** True when `key` matches the storage grammar exactly (never throws). */
export function isValidStorageKey(key: string): boolean {
  return STORAGE_KEY_PATTERN.test(key);
}

/**
 * Join the catch-all route segments of /api/storage/[...key] into a grammar
 * candidate. Path traversal shows up as `..`/`.` segments or a leading empty
 * segment (absolute path) — all rejected by the pattern check downstream.
 */
export function storageKeyFromSegments(segments: readonly string[]): string {
  return segments.join("/");
}
