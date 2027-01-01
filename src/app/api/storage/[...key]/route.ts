import { jsonError } from "@/lib/http";
import {
  getStorage,
  isValidStorageKey,
  storageKeyFromSegments,
} from "@/lib/storage";
import { verifyStorageToken } from "@/lib/storage/signing";

// App-mediated private storage route (ARCH §6.3, SEC-03): the ONLY path by
// which screenshot/diff bytes leave the app. HMAC capability token minted per
// render (≤600 s TTL), timing-safe verify, key grammar enforced — no listing,
// no traversal, no raw storage URLs. Driver-agnostic: identical behavior for
// the blob and libsql drivers (contract-tested). Bytes are private —
// Cache-Control: private, no-store.

const EXP_RE = /^\d{1,12}$/;

interface StorageRouteContext {
  params: Promise<{ key: string[] }>;
}

export async function GET(
  request: Request,
  context: StorageRouteContext,
): Promise<Response> {
  const { key: segments } = await context.params;
  const key = storageKeyFromSegments(segments ?? []);

  // key grammar first: tokens can only ever be minted for grammar-valid
  // keys, so a grammar-invalid key is 401 regardless of what else arrives
  if (!isValidStorageKey(key)) {
    return jsonError("unauthorized", "invalid storage token or key");
  }

  const url = new URL(request.url);
  const expRaw = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");
  if (expRaw === null || sig === null || !EXP_RE.test(expRaw)) {
    return jsonError("unauthorized", "invalid storage token or key");
  }

  const exp = Number(expRaw);
  if (!verifyStorageToken(key, exp, sig)) {
    return jsonError("unauthorized", "invalid storage token or key");
  }

  let bytes: Uint8Array;
  let contentType: string;
  try {
    const object = await getStorage().then((storage) => storage.get(key));
    if (object === null) {
      // valid token but nothing stored (unknown key) — uniform not_found
      return jsonError("not_found", "no stored object for this key", 404);
    }
    bytes = object.bytes;
    contentType = object.contentType;
  } catch {
    return jsonError("unavailable", "storage unavailable", 503);
  }

  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": "private, no-store",
    },
  });
}
