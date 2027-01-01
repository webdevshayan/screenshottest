import { afterAll, afterEach, describe, expect, it } from "vitest";

// The blob-driver contract matrix below talks to the msw blob backend; the
// SDK's undici fetch routes through tests/helpers/undici-stub.ts (vitest
// resolve.alias) so msw intercepts it — see vitest.config.ts + blob-mock.ts.

import { GET as storageGET } from "@/app/api/storage/[...key]/route";
import { getStorage } from "@/lib/storage";
import {
  mintStorageToken,
  mintStorageUrl,
  STORAGE_TOKEN_MAX_TTL_S,
  verifyStorageToken,
} from "@/lib/storage/signing";
import { deriveStorageHmacKey } from "@/lib/session";
import {
  applyBlobTestEnv,
  clearBlobTestEnv,
  createBlobMock,
} from "../helpers/blob-mock";
import { server } from "../helpers/msw-server";
import { afterAllCleanup, getTestDb, TEST_SESSION_SECRET } from "../helpers/db";

// /api/storage/[...key] — HMAC gate + byte serving (SEC-03). The FULL matrix
// runs TWICE — once for the libsql driver (real DB) and once for the Vercel
// Blob driver (msw) — proving identical route behavior for both drivers (D7).

const MONITOR_ID = "550e8400-e29b-41d4-a716-446655440000";
const RUN_ID = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = `shots/${MONITOR_ID}/${RUN_ID}.png`;
const OTHER_KEY = `diffs/${MONITOR_ID}.png`;
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);

const SIGNING_KEY = deriveStorageHmacKey(TEST_SESSION_SECRET);

function segmentsOf(key: string): string[] {
  return key.split("/");
}

function ctxFor(key: string[]): { params: Promise<{ key: string[] }> } {
  return { params: Promise.resolve({ key }) };
}

function requestFor(key: string, exp: number, sig: string): Request {
  return new Request(
    `http://localhost:3000/api/storage/${key}?exp=${exp}&sig=${encodeURIComponent(sig)}`,
  );
}

async function seedStorage(mode: "libsql" | "blob"): Promise<void> {
  clearBlobTestEnv();
  if (mode === "blob") {
    server.use(...createBlobMock().handlers);
    applyBlobTestEnv();
  }
  const storage = await getStorage();
  await storage.put(KEY, BYTES, "image/png");
}

async function runRouteContract(mode: "libsql" | "blob"): Promise<void> {
  await seedStorage(mode);

  // valid token → exact bytes, private cache posture
  const valid = mintStorageToken(KEY, { signingKey: SIGNING_KEY });
  const ok = await storageGET(
    requestFor(KEY, valid.exp, valid.sig),
    ctxFor(segmentsOf(KEY)),
  );
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("image/png");
  expect(ok.headers.get("cache-control")).toBe("private, no-store");
  const served = new Uint8Array(await ok.arrayBuffer());
  expect(Array.from(served)).toEqual(Array.from(BYTES));

  // expired token → 401 (uniform envelope, never echoes values)
  const expired = mintStorageToken(KEY, {
    signingKey: SIGNING_KEY,
    ttlS: 5,
    nowMs: Date.now() - 10_000,
  });
  const expiredRes = await storageGET(
    requestFor(KEY, expired.exp, expired.sig),
    ctxFor(segmentsOf(KEY)),
  );
  expect(expiredRes.status).toBe(401);

  // tampered signature → 401
  const tampered = `${valid.sig.slice(0, -2)}xy`;
  const tamperedRes = await storageGET(
    requestFor(KEY, valid.exp, tampered),
    ctxFor(segmentsOf(KEY)),
  );
  expect(tamperedRes.status).toBe(401);
  expect(await tamperedRes.text()).toBe(await expiredRes.text());

  // token for key A used on key B → 401 (sig covers the exact key string)
  const foreignRes = await storageGET(
    requestFor(OTHER_KEY, valid.exp, valid.sig),
    ctxFor(segmentsOf(OTHER_KEY)),
  );
  expect(foreignRes.status).toBe(401);

  // grammar-invalid keys → 401 (traversal segments; re-signed-but-hostile)
  const traversal = await storageGET(
    new Request(`http://localhost:3000/api/storage/x?exp=1&sig=y`),
    ctxFor(["shots", "..", `${RUN_ID}.png`]),
  );
  expect(traversal.status).toBe(401);
  const traversal2 = await storageGET(
    new Request(`http://localhost:3000/api/storage/x?exp=1&sig=y`),
    ctxFor(["..", "..", "etc-passwd.png"]),
  );
  expect(traversal2.status).toBe(401);
  expect(await traversal2.text()).toBe(await traversal.text());

  // missing / malformed query params → 401
  expect(
    (
      await storageGET(
        new Request(`http://localhost:3000/api/storage/${KEY}`),
        ctxFor(segmentsOf(KEY)),
      )
    ).status,
  ).toBe(401);
  expect(
    (
      await storageGET(
        new Request(`http://localhost:3000/api/storage/${KEY}?exp=abc&sig=${valid.sig}`),
        ctxFor(segmentsOf(KEY)),
      )
    ).status,
  ).toBe(401);
  expect(
    (
      await storageGET(
        new Request(`http://localhost:3000/api/storage/${KEY}?exp=${valid.exp}`),
        ctxFor(segmentsOf(KEY)),
      )
    ).status,
  ).toBe(401);

  // valid token for a grammar-valid key with nothing stored → 404
  const missing = mintStorageToken(OTHER_KEY, { signingKey: SIGNING_KEY });
  const missingRes = await storageGET(
    requestFor(OTHER_KEY, missing.exp, missing.sig),
    ctxFor(segmentsOf(OTHER_KEY)),
  );
  expect(missingRes.status).toBe(404);
}

describe("storage route — HMAC gate matrix (both drivers)", () => {
  afterEach(() => {
    clearBlobTestEnv();
  });
  afterAll(() => afterAllCleanup());

  it("contract: libsql driver", async () => {
    await getTestDb();
    await runRouteContract("libsql");
  });

  it("contract: vercel blob driver (msw)", async () => {
    await getTestDb();
    await runRouteContract("blob");
  });

  it("mint refuses TTLs above the 600 s clamp at mint-time (SEC-11)", () => {
    expect(() =>
      mintStorageToken(KEY, { signingKey: SIGNING_KEY, ttlS: STORAGE_TOKEN_MAX_TTL_S + 1 }),
    ).toThrow(/TTL out of range/);
    expect(() =>
      mintStorageToken(KEY, { signingKey: SIGNING_KEY, ttlS: 0 }),
    ).toThrow(/TTL out of range/);
    expect(() =>
      mintStorageToken(KEY, { signingKey: SIGNING_KEY, ttlS: 1.5 }),
    ).toThrow(/TTL out of range/);
  });

  it("verify rejects wrong-length sigs before the timing-safe compare", async () => {
    await getTestDb();
    const token = mintStorageToken(KEY, { signingKey: SIGNING_KEY });
    expect(verifyStorageToken(KEY, token.exp, token.sig, { signingKey: SIGNING_KEY })).toBe(true);
    expect(verifyStorageToken(KEY, token.exp, "", { signingKey: SIGNING_KEY })).toBe(false);
    expect(verifyStorageToken(KEY, token.exp, "ab", { signingKey: SIGNING_KEY })).toBe(false);
    expect(verifyStorageToken(KEY, token.exp, `${token.sig}${token.sig}`, { signingKey: SIGNING_KEY })).toBe(false);
    expect(verifyStorageToken(KEY, 0, token.sig, { signingKey: SIGNING_KEY })).toBe(false);
    expect(verifyStorageToken(KEY, NaN, token.sig, { signingKey: SIGNING_KEY })).toBe(false);
  });

  it("mintStorageUrl produces a path-only expiring URL", () => {
    const url = mintStorageUrl(KEY, { signingKey: SIGNING_KEY });
    expect(url.startsWith(`/api/storage/${KEY}?exp=`)).toBe(true);
    expect(url).toContain("&sig=");
    // never a raw storage URL (I6/SEC-03)
    expect(url).not.toContain("blob.vercel-storage.com");
  });
});
