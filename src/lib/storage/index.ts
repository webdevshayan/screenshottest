import { getDb, resolveBlobToken } from "@/db/index";
import { BlobStorageDriver } from "./blob-driver";
import { LibsqlStorageDriver } from "./libsql-driver";
import type { Storage, StorageMode } from "./types";

export type { Storage, StorageMode, StoredObject } from "./types";
export { MAX_STORAGE_OBJECT_BYTES, StorageOversizeError } from "./types";
export { isValidStorageKey, STORAGE_KEY_PATTERN, storageKeyFromSegments } from "./keys";

// Storage factory (ARCHITECTURE §6.2, one-line selection): the Vercel Blob
// driver is selected ONLY when BLOB_READ_WRITE_TOKEN is present; absence
// (the default in dev/test/CI and the MVP posture) selects the libsql
// BLOB-table driver. The token itself is read exclusively in src/db/index.ts
// (env-access allowlist, SEC-09) and never leaves that module as a value.

/** Config-only storage mode for healthz — touches no table, creates no client. */
export function getStorageMode(
  source: Record<string, string | undefined> = process.env,
): StorageMode {
  return resolveBlobToken(source) !== undefined ? "blob" : "libsql";
}

/**
 * The process-wide storage handle for the selected driver: BLOB_READ_WRITE_TOKEN
 * present → Vercel Blob driver; absent (default in dev/test/CI and the MVP
 * posture) → libsql BLOB-table driver. Identical interface either way (I4's
 * sibling for storage); serving is app-mediated for both (D7).
 */
export async function getStorage(): Promise<Storage> {
  const blobToken = resolveBlobToken();
  if (blobToken !== undefined) {
    return new BlobStorageDriver(blobToken);
  }
  return new LibsqlStorageDriver(await getDb());
}
