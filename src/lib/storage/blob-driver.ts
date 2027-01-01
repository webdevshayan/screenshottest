import { del, get, list, put } from "@vercel/blob";
import { isValidStorageKey } from "./keys";
import {
  MAX_STORAGE_OBJECT_BYTES,
  StorageOversizeError,
  type Storage,
  type StoredObject,
} from "./types";

// Vercel Blob storage driver (ARCHITECTURE §6.2, D4: @vercel/blob 2.9.0
// classic API). This is the ONE SDK import site for the whole app — the
// storage interface is the only surface anyone else touches, and raw blob
// capability URLs never leave this file (I6: private screenshots by
// construction; serving goes through the app-mediated HMAC route).
//
// The read-write token is passed in by the factory (it is read exclusively
// in src/db/index.ts per the env-access allowlist, SEC-09) and forwarded to
// every SDK call explicitly — the SDK's own env lookup is never relied on.
//
// addRandomSuffix: true means the stored pathname gains a server-side random
// suffix, so key → blob mapping goes through list({ prefix }) (our keys carry
// unguessable UUID ids, so the prefix match is unambiguous). The prefix
// excludes the ".png" extension because the suffix is inserted before it.

export class BlobStorageDriver implements Storage {
  readonly id = "blob" as const;

  constructor(private readonly token: string) {}

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    if (!isValidStorageKey(key)) {
      throw new Error("storage put rejected: key outside the storage grammar");
    }
    if (bytes.length > MAX_STORAGE_OBJECT_BYTES) {
      throw new StorageOversizeError();
    }
    // exact 2.9.0 signature (compile-time proof via the SDK's PutCommandOptions)
    await put(key, Buffer.from(bytes), {
      access: "public",
      addRandomSuffix: true,
      contentType,
      token: this.token,
    });
  }

  async get(key: string): Promise<StoredObject | null> {
    if (!isValidStorageKey(key)) {
      return null;
    }
    const prefix = key.slice(0, -".png".length);
    const listing = await list({ prefix, limit: 1, token: this.token });
    const blob = listing.blobs[0];
    if (blob === undefined) {
      return null;
    }
    const result = await get(blob.url, { access: "public", token: this.token });
    // the SDK returns null on 404 (blob vanished between list and get)
    if (result === null || result.statusCode !== 200) {
      return null;
    }
    const buffered = await new Response(result.stream).arrayBuffer();
    return { bytes: new Uint8Array(buffered), contentType: result.blob.contentType };
  }

  async delete(key: string): Promise<void> {
    if (!isValidStorageKey(key)) {
      return;
    }
    const prefix = key.slice(0, -".png".length);
    const listing = await list({ prefix, limit: 1, token: this.token });
    const urls = listing.blobs.map((b) => b.url);
    if (urls.length === 0) {
      return;
    }
    await del(urls, { token: this.token });
  }
}
