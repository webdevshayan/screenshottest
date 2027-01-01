import { getDbMode } from "@/db";

// healthz (ARCH §2): liveness + DB mode WITHOUT touching any table or
// creating a client — the mode is derived from configuration only.
export async function GET(): Promise<Response> {
  return Response.json(
    { ok: true, dbMode: getDbMode() },
    { headers: { "cache-control": "no-store" } },
  );
}
