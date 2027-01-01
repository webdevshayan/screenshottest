import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LibsqlStorageDriver } from "@/lib/storage/libsql-driver";
import {
  MAX_STORAGE_OBJECT_BYTES,
  StorageOversizeError,
} from "@/lib/storage/types";
import { afterAllCleanup, getTestDb } from "../helpers/db";

// libsql storage driver — real DB (tmp file), network-free. Round-trips for
// 1-byte and 2 MB payloads, unknown-key null, delete, upsert semantics,
// 8 MB cap and key-grammar enforcement on every operation.

const KEY = "shots/550e8400-e29b-41d4-a716-446655440000/9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d.png";
const KEY_2 = "diffs/550e8400-e29b-41d4-a716-446655440000.png";
const UNKNOWN = "shots/00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000001.png";

describe("libsql storage driver", () => {
  let driver: LibsqlStorageDriver;

  beforeAll(async () => {
    const { db } = await getTestDb();
    driver = new LibsqlStorageDriver(db);
  });
  afterAll(() => afterAllCleanup());

  it("round-trips a 1-byte payload with its content type", async () => {
    await driver.put(KEY, new Uint8Array([0x89]), "image/png");
    const got = await driver.get(KEY);
    expect(got).not.toBeNull();
    expect(got?.contentType).toBe("image/png");
    expect(got?.bytes).toEqual(new Uint8Array([0x89]));
  });

  it("round-trips a 2 MB payload byte-exactly", async () => {
    const bytes = new Uint8Array(2 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i += 4096) {
      bytes[i] = (i / 4096) % 251;
    }
    await driver.put(KEY, bytes, "image/png");
    const got = await driver.get(KEY);
    expect(got).not.toBeNull();
    expect(got?.bytes.length).toBe(bytes.length);
    // spot integrity + length equality (full deep-equal of 2 MB is slow noise)
    expect(got?.bytes[0]).toBe(0);
    expect(got?.bytes[4096 * 100]).toBe(100 % 251);
    expect(got?.bytes[bytes.length - 1]).toBe(bytes[bytes.length - 1]);
    expect(Array.from(got!.bytes)).toEqual(Array.from(bytes));
  });

  it("returns null for an unknown (grammar-valid) key", async () => {
    expect(await driver.get(UNKNOWN)).toBeNull();
  });

  it("overwrites on re-put of the same key (upsert, no duplicate row)", async () => {
    await driver.put(KEY, new Uint8Array([1, 2, 3]), "image/png");
    await driver.put(KEY, new Uint8Array([9]), "image/png");
    const got = await driver.get(KEY);
    expect(got?.bytes).toEqual(new Uint8Array([9]));
  });

  it("delete removes the row; subsequent get → null; delete of unknown key is a no-op", async () => {
    await driver.put(KEY_2, new Uint8Array([1, 2]), "image/png");
    await driver.delete(KEY_2);
    expect(await driver.get(KEY_2)).toBeNull();
    await expect(driver.delete(KEY_2)).resolves.toBeUndefined();
    await expect(driver.delete(UNKNOWN)).resolves.toBeUndefined();
  });

  it("rejects puts above the 8 MB cap", async () => {
    const tooBig = new Uint8Array(MAX_STORAGE_OBJECT_BYTES + 1);
    await expect(driver.put(KEY, tooBig, "image/png")).rejects.toBeInstanceOf(
      StorageOversizeError,
    );
    // exactly at cap is allowed
    const atCap = new Uint8Array(MAX_STORAGE_OBJECT_BYTES);
    await expect(driver.put(KEY, atCap, "image/png")).resolves.toBeUndefined();
    expect((await driver.get(KEY))?.bytes.length).toBe(MAX_STORAGE_OBJECT_BYTES);
  });

  it("rejects keys outside the grammar on put and never reads them on get", async () => {
    await expect(
      driver.put("shots/../escape.png", new Uint8Array([1]), "image/png"),
    ).rejects.toThrow(/grammar/);
    await expect(
      driver.put("other/550e8400-e29b-41d4-a716-446655440000.png", new Uint8Array([1]), "image/png"),
    ).rejects.toThrow(/grammar/);
    // hostile get/delete: fail-closed null / no-op, no row ever surfaces
    expect(await driver.get(`shots/../${KEY}.png`)).toBeNull();
    await expect(driver.delete(`diffs/../../secret.png`)).resolves.toBeUndefined();
  });

  it("exposes the libsql driver id", () => {
    expect(driver.id).toBe("libsql");
  });
});
