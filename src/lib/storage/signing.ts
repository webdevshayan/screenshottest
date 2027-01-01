import { createHmac, timingSafeEqual } from "node:crypto";
import { deriveStorageHmacKey } from "../session";

// Storage HMAC signing (ARCH §6.3, SEC-03/SEC-11): capability tokens for the
// app-mediated /api/storage route. sig = HMAC-SHA256(STORAGE_KEY, `${key}:${exp}`)
// where STORAGE_KEY = HKDF(SESSION_SECRET, info "st-storage-v1") — no extra
// env var (D7). TTL ≤ 600 s, minted fresh per render, timing-safe verify,
// never logged. crypto-only randomness/compare (SEC-11: no Math.random).

export const STORAGE_TOKEN_MAX_TTL_S = 600;
export const STORAGE_TOKEN_DEFAULT_TTL_S = 600;

export interface MintedStorageToken {
  key: string;
  /** Unix seconds — expiry (inclusive upper bound: valid while exp > now). */
  exp: number;
  /** base64url HMAC-SHA256 over `${key}:${exp}`. */
  sig: string;
}

export interface StorageSigningOptions {
  ttlS?: number;
  nowMs?: number;
  signingKey?: Buffer;
}

function hmacFor(key: string, exp: number, signingKey: Buffer): string {
  return createHmac("sha256", signingKey).update(`${key}:${exp}`).digest("base64url");
}

/**
 * Mint a storage token for a grammar-valid key. ttlS is CLAMPED to the 600 s
 * maximum at mint-time — an out-of-range TTL is refused loudly (SEC-11).
 */
export function mintStorageToken(
  key: string,
  options: StorageSigningOptions = {},
): MintedStorageToken {
  const ttlS = options.ttlS ?? STORAGE_TOKEN_DEFAULT_TTL_S;
  if (!Number.isInteger(ttlS) || ttlS < 1 || ttlS > STORAGE_TOKEN_MAX_TTL_S) {
    throw new Error(
      `storage token TTL out of range (1-${STORAGE_TOKEN_MAX_TTL_S}s)`,
    );
  }
  const nowMs = options.nowMs ?? Date.now();
  const exp = Math.floor(nowMs / 1000) + ttlS;
  const signingKey = options.signingKey ?? deriveStorageHmacKey();
  return { key, exp, sig: hmacFor(key, exp, signingKey) };
}

export interface VerifyStorageTokenOptions {
  nowMs?: number;
  signingKey?: Buffer;
}

/**
 * Verify a minted token for the given key. Returns false (never throws) for
 * malformed exp/sig, expired tokens, wrong signatures, or wrong keys.
 */
export function verifyStorageToken(
  key: string,
  exp: number,
  sig: string,
  options: VerifyStorageTokenOptions = {},
): boolean {
  if (!Number.isFinite(exp) || exp <= 0) {
    return false;
  }
  if (typeof sig !== "string" || sig.length === 0) {
    return false;
  }
  const nowMs = options.nowMs ?? Date.now();
  const nowS = Math.floor(nowMs / 1000);
  if (exp <= nowS) {
    return false; // expired (exp is an inclusive upper bound)
  }
  const signingKey = options.signingKey ?? deriveStorageHmacKey();
  const expected = hmacFor(key, exp, signingKey);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  // length guard BEFORE timingSafeEqual (throws on length mismatch)
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Mint a fresh expiring URL for the private storage route (path-only —
 * images are rendered via same-origin relative URLs, never raw storage URLs).
 */
export function mintStorageUrl(
  key: string,
  options: StorageSigningOptions = {},
): string {
  const token = mintStorageToken(key, options);
  return `/api/storage/${key}?exp=${token.exp}&sig=${token.sig}`;
}
