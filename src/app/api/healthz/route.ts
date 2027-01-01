import { getDbMode } from "@/db";
import { getStorageMode } from "@/lib/storage";

// healthz (ARCH §2): liveness + DB mode + storage mode WITHOUT touching any
// table or creating a client — both modes derive from configuration only.
// DEV-6: storageMode joins at T11 when the storage factory exists.
export async function GET(): Promise<Response> {
  return Response.json(
    { ok: true, dbMode: getDbMode(), storageMode: getStorageMode() },
    { headers: { "cache-control": "no-store" } },
  );
}
