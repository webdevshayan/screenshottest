import { requireApiSession, clearSessionCookieString } from "@/lib/session";
import { assertSameOrigin } from "@/lib/csrf";
import { jsonError, jsonOk } from "@/lib/http";
import { isProductionEnv } from "@/lib/env";

// POST /api/auth/logout — requires a valid session; clears the cookie.
export async function POST(request: Request): Promise<Response> {
  if (!assertSameOrigin(request)) {
    return jsonError("forbidden", "origin mismatch", 403);
  }
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  return jsonOk({ ok: true }, 200, {
    "set-cookie": clearSessionCookieString(isProductionEnv()),
  });
}
