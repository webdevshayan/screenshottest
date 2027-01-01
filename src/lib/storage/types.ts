// Storage abstraction (ARCHITECTURE §6.1): both drivers (Vercel Blob, libsql
// BLOB table) implement this exact interface. Serving is app-mediated through
// the HMAC route (T12) — getSignedUrl is deliberately NOT part of the
// interface so the privacy posture cannot drift between drivers (D7).

export type StorageMode = "blob" | "libsql";

export interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
}

export interface Storage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  readonly id: StorageMode;
}

/** Screenshot/diff byte cap (ARCH §4.4: screenshot ≤8 MB after capture). */
export const MAX_STORAGE_OBJECT_BYTES = 8 * 1024 * 1024;

/** Raised by put() when the payload exceeds MAX_STORAGE_OBJECT_BYTES. */
export class StorageOversizeError extends Error {
  constructor() {
    super("stored object exceeds the size cap");
    this.name = "StorageOversizeError";
  }
}
