import { eq } from "drizzle-orm";
import { blobs } from "@/db/schema";
import type { Db } from "@/db/index";
import { isValidStorageKey } from "./keys";
import {
  MAX_STORAGE_OBJECT_BYTES,
  StorageOversizeError,
  type Storage,
  type StoredObject,
} from "./types";

// libsql storage driver (ARCHITECTURE §6.2): bytes live in the `blobs` table
// (key PK, content_type, bytes BLOB, size, created_at — DATA_MODEL §3).
// MVP default everywhere (dev/test/CI and prod until BLOB_READ_WRITE_TOKEN
// is provisioned): screenshots/diff images as BLOB rows, never public URLs.

export class LibsqlStorageDriver implements Storage {
  readonly id = "libsql" as const;

  constructor(private readonly db: Db) {}

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    if (!isValidStorageKey(key)) {
      throw new Error("storage put rejected: key outside the storage grammar");
    }
    if (bytes.length > MAX_STORAGE_OBJECT_BYTES) {
      throw new StorageOversizeError();
    }
    const payload = Buffer.from(bytes);
    await this.db
      .insert(blobs)
      .values({ key, contentType, bytes: payload, size: bytes.length })
      .onConflictDoUpdate({
        target: blobs.key,
        set: { contentType, bytes: payload, size: bytes.length },
      });
  }

  async get(key: string): Promise<StoredObject | null> {
    // fail-closed on hostile keys: never even query for them
    if (!isValidStorageKey(key)) {
      return null;
    }
    const rows = await this.db
      .select()
      .from(blobs)
      .where(eq(blobs.key, key))
      .limit(1);
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return { bytes: new Uint8Array(row.bytes), contentType: row.contentType };
  }

  async delete(key: string): Promise<void> {
    if (!isValidStorageKey(key)) {
      return;
    }
    await this.db.delete(blobs).where(eq(blobs.key, key));
  }
}
