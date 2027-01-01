import { afterEach, describe, expect, it } from "vitest";

// NOTE: the SDK's undici fetch is routed through tests/helpers/undici-stub.ts
// via the vitest resolve.alias (see vitest.config.ts) — msw intercepts it.

import { getStorage } from "@/lib/storage";
import { BlobStorageDriver } from "@/lib/storage/blob-driver";
import { LibsqlStorageDriver } from "@/lib/storage/libsql-driver";
import {
  applyBlobTestEnv,
  clearBlobTestEnv,
  createBlobMock,
  FAKE_BLOB_TOKEN,
  type BlobMock,
} from "../helpers/blob-mock";
import { server } from "../helpers/msw-server";
import { getTestDb } from "../helpers/db";

// Vercel Blob driver against a mocked blob backend (msw) — network-free.
// Exercises the REAL SDK protocol (2.9.0 classic API) end-to-end: put with
// addRandomSuffix, key→blob prefix mapping, byte download, delete-by-listing.
// Global setup (setup-node.ts) listens + resets handlers; each test registers
// a fresh mock so store state never leaks between tests.

const KEY = "shots/550e8400-e29b-41d4-a716-446655440000/9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d.png";
const UNKNOWN = "shots/00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000001.png";

async function useBlobDriver(): Promise<{ driver: Awaited<ReturnType<typeof getStorage>>; mock: BlobMock }> {
  const mock = createBlobMock();
  server.use(...mock.handlers);
  applyBlobTestEnv();
  return { driver: await getStorage(), mock };
}

describe("vercel blob driver (msw-mocked endpoints)", () => {
  afterEach(() => {
    clearBlobTestEnv();
  });

  it("factory selects the blob driver only when BLOB_READ_WRITE_TOKEN is present", async () => {
    await getTestDb();
    applyBlobTestEnv();
    expect((await getStorage()).id).toBe("blob");

    clearBlobTestEnv();
    expect((await getStorage()).id).toBe("libsql");

    process.env["BLOB_READ_WRITE_TOKEN"] = ""; // empty counts as absent
    expect((await getStorage()).id).toBe("libsql");
    expect(new LibsqlStorageDriver((await getTestDb()).db).id).toBe("libsql");
    expect(new BlobStorageDriver(FAKE_BLOB_TOKEN).id).toBe("blob");
  });

  it("put calls the SDK with the exact 2.9.0 signatures (access public + random suffix + content type)", async () => {
    await getTestDb();
    const { driver, mock } = await useBlobDriver();
    await driver.put(KEY, new Uint8Array([1, 2, 3]), "image/png");
    expect(mock.puts).toHaveLength(1);
    const put = mock.puts[0]!;
    expect(put.pathname).toBe(KEY);
    expect(put.access).toBe("public");
    expect(put.addRandomSuffix).toBe("1");
    expect(put.contentType).toBe("image/png");
    expect(put.authorization).toBe(`Bearer ${FAKE_BLOB_TOKEN}`);
    // the mock store stored a SUFFIXED pathname (addRandomSuffix simulation)
    const storedKeys = Array.from(mock.store.keys());
    expect(storedKeys).toHaveLength(1);
    expect(storedKeys[0]).not.toBe(KEY);
    expect(storedKeys[0]!.startsWith("shots/550e8400")).toBe(true);
    expect(storedKeys[0]!.endsWith(".png")).toBe(true);
  });

  it("get maps the key through the blob listing and returns exact bytes", async () => {
    await getTestDb();
    const { driver } = await useBlobDriver();
    const bytes = new Uint8Array(64 * 1024);
    bytes.set([0x89, 0x50, 0x4e, 0x47], 0);
    await driver.put(KEY, bytes, "image/png");
    const got = await driver.get(KEY);
    expect(got).not.toBeNull();
    expect(got?.contentType).toBe("image/png");
    expect(got?.bytes.length).toBe(bytes.length);
    expect(Array.from(got!.bytes)).toEqual(Array.from(bytes));
  });

  it("returns null for an unknown key (listing empty → no download)", async () => {
    await getTestDb();
    const { driver } = await useBlobDriver();
    expect(await driver.get(UNKNOWN)).toBeNull();
  });

  it("delete removes the suffixed blob by listed URL; subsequent get → null", async () => {
    await getTestDb();
    const { driver, mock } = await useBlobDriver();
    await driver.put(KEY, new Uint8Array([7]), "image/png");
    expect(await driver.get(KEY)).not.toBeNull();
    await driver.delete(KEY);
    expect(mock.deletedUrls).toHaveLength(1);
    expect(mock.deletedUrls[0]!.length).toBe(1);
    expect(await driver.get(KEY)).toBeNull();
  });

  it("rejects keys outside the grammar and oversize payloads (same posture as libsql)", async () => {
    await getTestDb();
    const { driver } = await useBlobDriver();
    await expect(
      driver.put("shots/../escape.png", new Uint8Array([1]), "image/png"),
    ).rejects.toThrow(/grammar/);
    await expect(
      driver.put(KEY, new Uint8Array(8 * 1024 * 1024 + 1), "image/png"),
    ).rejects.toThrow(/exceeds the size cap/);
    expect(await driver.get("shots/../escape.png")).toBeNull();
  });

  it("round-trips a 2 MB payload through the SDK protocol", async () => {
    await getTestDb();
    const { driver } = await useBlobDriver();
    const bytes = new Uint8Array(2 * 1024 * 1024);
    bytes[0] = 0x89;
    bytes[bytes.length - 1] = 0x42;
    await driver.put(KEY, bytes, "image/png");
    const got = await driver.get(KEY);
    expect(got?.bytes.length).toBe(bytes.length);
    expect(got?.bytes[0]).toBe(0x89);
    expect(got?.bytes[bytes.length - 1]).toBe(0x42);
  });
});
