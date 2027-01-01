import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_S,
  clearSessionCookieString,
  deriveHmacKeyForInfo,
  deriveStorageHmacKey,
  requireApiSession,
  sessionCookieString,
  signSession,
  verifySession,
} from "@/lib/session";

const SECRET_A = "unit-test-secret-a-0123456789abcdef0123456789";
const SECRET_B = "unit-test-secret-b-0123456789abcdef0123456789";

describe("session — sign/verify", () => {
  it("round-trips a valid session", () => {
    const { value } = signSession("op-uid-1", { secret: SECRET_A });
    const session = verifySession(value, { secret: SECRET_A });
    expect(session).toEqual({ uid: "op-uid-1" });
  });

  it("rejects an expired session", () => {
    const { value } = signSession("op-uid-1", {
      secret: SECRET_A,
      nowMs: Date.UTC(2027, 0, 1),
      ttlS: 100,
    });
    expect(
      verifySession(value, { secret: SECRET_A, nowMs: Date.UTC(2027, 0, 1) + 101_000 }),
    ).toBeNull();
    // boundary: at the exp second the session is expired (exp is exclusive)
    expect(
      verifySession(value, { secret: SECRET_A, nowMs: Date.UTC(2027, 0, 1) + 100_000 }),
    ).toBeNull();
    // one second before expiry is still valid
    expect(
      verifySession(value, { secret: SECRET_A, nowMs: Date.UTC(2027, 0, 1) + 99_000 }),
    ).toEqual({ uid: "op-uid-1" });
  });

  it("rejects tampered payloads and signatures (single bit flip)", () => {
    const { value } = signSession("op-uid-1", { secret: SECRET_A });
    const [body, sig] = value.split(".");
    // flip one character of the body — FIRST char (always carries data bits;
    // flipping the LAST char can land in base64 padding bits, which decodes
    // to identical bytes and legitimately still verifies)
    const flippedBody = `B${body!.slice(1)}`;
    expect(verifySession(`${flippedBody}.${sig}`, { secret: SECRET_A })).toBeNull();
    // flip one character of the signature (same padding rule → first char)
    const flippedSig = `${sig!.startsWith("B") ? "A" : "B"}${sig!.slice(1)}`;
    expect(verifySession(`${body}.${flippedSig}`, { secret: SECRET_A })).toBeNull();
  });

  it("rejects wrong-key signatures", () => {
    const { value } = signSession("op-uid-1", { secret: SECRET_A });
    expect(verifySession(value, { secret: SECRET_B })).toBeNull();
  });

  it("rejects truncated values without throwing (length guard)", () => {
    const { value } = signSession("op-uid-1", { secret: SECRET_A });
    const [body, sig] = value.split(".");
    expect(verifySession(`${body}.${sig!.slice(0, 8)}`, { secret: SECRET_A })).toBeNull();
    expect(verifySession(`${sig}`, { secret: SECRET_A })).toBeNull();
    expect(verifySession(`${body}.`, { secret: SECRET_A })).toBeNull();
    expect(verifySession(`.${sig}`, { secret: SECRET_A })).toBeNull();
    expect(verifySession("not-a-session", { secret: SECRET_A })).toBeNull();
    expect(verifySession("", { secret: SECRET_A })).toBeNull();
    expect(verifySession(undefined, { secret: SECRET_A })).toBeNull();
    expect(verifySession(null, { secret: SECRET_A })).toBeNull();
  });

  it("rejects malformed / future-version payloads", () => {
    const sign = (payload: object): string => {
      // craft values with the same HMAC shape so only the payload differs
      const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      const sig = createHmac("sha256", SECRET_A).update(body).digest("base64url");
      return `${body}.${sig}`;
    };
    expect(verifySession(sign({ uid: "u", exp: 9999999999, v: 2 }), { secret: SECRET_A })).toBeNull();
    expect(verifySession(sign({ exp: 9999999999, v: 1 }), { secret: SECRET_A })).toBeNull();
    expect(verifySession(sign({ uid: "", exp: 9999999999, v: 1 }), { secret: SECRET_A })).toBeNull();
    expect(verifySession(sign({ uid: "u", v: 1 }), { secret: SECRET_A })).toBeNull();
    expect(verifySession(sign({ uid: "u", exp: "soon", v: 1 }), { secret: SECRET_A })).toBeNull();
    const garbage = Buffer.from("not json").toString("base64url");
    expect(verifySession(`${garbage}.${sign({ uid: "u", exp: 9999999999, v: 1 }).split(".")[1]}`, { secret: SECRET_A })).toBeNull();
  });

  it("honors the requested ttl and 7-day default", () => {
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    expect(signSession("u", { secret: SECRET_A, nowMs: now }).maxAge).toBe(SESSION_MAX_AGE_S);
    const short = signSession("u", { secret: SECRET_A, nowMs: now, ttlS: 60 });
    expect(short.maxAge).toBe(60);
    expect(verifySession(short.value, { secret: SECRET_A, nowMs: now + 61_000 })).toBeNull();
  });
});

describe("session — cookie flag audit (SEC-05)", () => {
  it("produces the exact dev flag string", () => {
    expect(sessionCookieString("VAL", false)).toBe(
      "st_session=VAL; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800",
    );
  });

  it("produces the exact production flag string (Secure added)", () => {
    expect(sessionCookieString("VAL", true)).toBe(
      "st_session=VAL; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=604800",
    );
  });

  it("clearing cookie zeroes Max-Age with identical flags", () => {
    expect(clearSessionCookieString(true)).toBe(
      "st_session=; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=0",
    );
    expect(clearSessionCookieString(false)).toBe(
      "st_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
    );
  });

  it("cookie name is exactly st_session", () => {
    expect(SESSION_COOKIE_NAME).toBe("st_session");
  });
});

describe("session — HKDF storage key derivation", () => {
  it("is deterministic for the same secret", () => {
    expect(Buffer.compare(deriveStorageHmacKey(SECRET_A), deriveStorageHmacKey(SECRET_A))).toBe(0);
  });

  it("differs across secrets and info strings (domain separation)", () => {
    expect(Buffer.compare(deriveStorageHmacKey(SECRET_A), deriveStorageHmacKey(SECRET_B))).not.toBe(0);
    expect(
      Buffer.compare(
        deriveHmacKeyForInfo(SECRET_A, "st-storage-v1"),
        deriveHmacKeyForInfo(SECRET_A, "st-other-v1"),
      ),
    ).not.toBe(0);
  });

  it("derives a 32-byte key", () => {
    expect(deriveStorageHmacKey(SECRET_A).length).toBe(32);
  });
});

describe("requireApiSession — cookie header parsing", () => {
  it("finds st_session among other cookies", () => {
    const { value } = signSession("uid-x", { secret: SECRET_A });
    const request = new Request("http://localhost:3000/api/monitors", {
      headers: { cookie: `other=1; ${SESSION_COOKIE_NAME}=${value}; third=3` },
    });
    expect(requireApiSession(request, { secret: SECRET_A })).toEqual({ uid: "uid-x" });
  });

  it("returns null without a session cookie", () => {
    const request = new Request("http://localhost:3000/api/monitors", {
      headers: { cookie: "other=1" },
    });
    expect(requireApiSession(request)).toBeNull();
    const bare = new Request("http://localhost:3000/api/monitors");
    expect(requireApiSession(bare)).toBeNull();
  });
});
