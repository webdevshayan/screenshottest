import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSecrets } from "./secrets";

// Session auth (ARCH §10, SEC-05) — single-operator MVP, documented honestly.
//
// Stateless HMAC-signed cookie `st_session = base64url(payload).base64url(sig)`
// with payload { uid, exp, v: 1 }. No sessions table (D2). Verification is
// constant-time with a length guard before timingSafeEqual.
//
// NO middleware.ts exists by design: session checks live in requireSession()
// (pages, redirects) and requireApiSession() (route handlers) — documented
// here as intentional, per BUILD_PLAN T07.

export const SESSION_COOKIE_NAME = "st_session";
/** 7 days, matching Max-Age below (ARCH §10). */
export const SESSION_MAX_AGE_S = 604800;
export const SESSION_VERSION = 1;

interface SessionPayload {
  uid: string;
  exp: number; // unix seconds
  v: 1;
}

const B64URL_OK = /^[A-Za-z0-9_-]+$/;

function toBase64Url(buf: Buffer): string {
  return buf.toString("base64url");
}

function fromBase64Url(value: string): Buffer | null {
  if (value.length === 0 || !B64URL_OK.test(value)) {
    return null;
  }
  try {
    return Buffer.from(value, "base64url");
  } catch {
    return null;
  }
}

function hmacKey(secret: string): Buffer {
  return Buffer.from(secret, "utf8");
}

export interface SignSessionOptions {
  nowMs?: number;
  ttlS?: number;
  secret?: string;
}

/** Sign a session value for the given operator uid. */
export function signSession(
  uid: string,
  options: SignSessionOptions = {},
): { value: string; maxAge: number; expiresAtS: number } {
  const secret = options.secret ?? getSecrets().sessionSecret;
  const nowMs = options.nowMs ?? Date.now();
  const ttlS = options.ttlS ?? SESSION_MAX_AGE_S;
  const exp = Math.floor(nowMs / 1000) + ttlS;
  const payload: SessionPayload = { uid, exp, v: SESSION_VERSION };
  const body = toBase64Url(Buffer.from(JSON.stringify(payload), "utf8"));
  const sig = toBase64Url(createHmac("sha256", hmacKey(secret)).update(body).digest());
  return { value: `${body}.${sig}`, maxAge: ttlS, expiresAtS: exp };
}

export interface VerifySessionOptions {
  nowMs?: number;
  secret?: string;
}

/**
 * Verify a session value. Returns { uid } or null. Tampered, truncated,
 * wrong-key, expired, or wrong-version inputs all yield null (uniform).
 */
export function verifySession(
  value: string | undefined | null,
  options: VerifySessionOptions = {},
): { uid: string } | null {
  if (value === undefined || value === null) {
    return null;
  }
  const sep = value.indexOf(".");
  if (sep === -1) {
    return null;
  }
  const body = value.slice(0, sep);
  const sig = value.slice(sep + 1);
  if (body.length === 0 || sig.length === 0) {
    return null;
  }
  const bodyBuf = fromBase64Url(body);
  const sigBuf = fromBase64Url(sig);
  if (bodyBuf === null || sigBuf === null) {
    return null;
  }
  const secret = options.secret ?? getSecrets().sessionSecret;
  const expected = createHmac("sha256", hmacKey(secret)).update(body).digest();
  // length guard BEFORE timingSafeEqual (throws on length mismatch)
  if (sigBuf.length !== expected.length) {
    return null;
  }
  if (!timingSafeEqual(sigBuf, expected)) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(bodyBuf.toString("utf8")) as unknown;
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const rec = payload as Record<string, unknown>;
  if (rec["v"] !== SESSION_VERSION) {
    return null;
  }
  if (typeof rec["uid"] !== "string" || rec["uid"].length === 0) {
    return null;
  }
  if (typeof rec["exp"] !== "number" || !Number.isFinite(rec["exp"])) {
    return null;
  }
  const nowS = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (rec["exp"] <= nowS) {
    return null;
  }
  return { uid: rec["uid"] };
}

/**
 * Exact Set-Cookie value (SEC-05 flag audit). Flags per ARCH §10:
 * HttpOnly; SameSite=Lax; [Secure]; Path=/; Max-Age=604800.
 */
export function sessionCookieString(value: string, production: boolean): string {
  const base = `${SESSION_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax`;
  return `${base}${production ? "; Secure" : ""}; Path=/; Max-Age=${SESSION_MAX_AGE_S}`;
}

/** Clearing cookie — Max-Age=0, identical flag posture. */
export function clearSessionCookieString(production: boolean): string {
  const base = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax`;
  return `${base}${production ? "; Secure" : ""}; Path=/; Max-Age=0`;
}

function getCookieFromHeader(cookieHeader: string | null, name: string): string | undefined {
  if (cookieHeader === null) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) {
      continue;
    }
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return undefined;
}

/** Session for API routes — reads the cookie from the Request itself (testable). */
export function requireApiSession(
  request: Request,
  options: VerifySessionOptions = {},
): { uid: string } | null {
  return verifySession(
    getCookieFromHeader(request.headers.get("cookie"), SESSION_COOKIE_NAME),
    options,
  );
}

/**
 * Session for pages (server components). Redirects to /login when absent or
 * invalid — never leaves gating to the client (SEC-12).
 */
export async function requireSession(): Promise<{ uid: string }> {
  const store = await cookies();
  const session = verifySession(store.get(SESSION_COOKIE_NAME)?.value);
  if (session === null) {
    redirect("/login");
  }
  return session;
}

// ---------------------------------------------------------------------------
// HKDF storage-key derivation (D7: no extra env var)

const HKDF_INFO_STORAGE = "st-storage-v1";

function hkdfKey(secret: string, info: string): Buffer {
  const ikm = Buffer.from(secret, "utf8");
  // RFC 5869: absent salt → zeros of hash length (SHA-256 → 32 bytes)
  const salt = Buffer.alloc(32, 0);
  return Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info, "utf8"), 32));
}

/**
 * Deterministic HMAC key for storage signing (T12 route), HKDF-derived from
 * SESSION_SECRET with the "st-storage-v1" domain separator.
 */
export function deriveStorageHmacKey(secret?: string): Buffer {
  return hkdfKey(secret ?? getSecrets().sessionSecret, HKDF_INFO_STORAGE);
}

/** Exposed for tests proving domain separation across info strings. */
export function deriveHmacKeyForInfo(secret: string, info: string): Buffer {
  return hkdfKey(secret, info);
}
