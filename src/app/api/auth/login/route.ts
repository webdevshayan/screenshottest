import { z } from "zod";
import { getDb, getDbClient } from "@/db";
import { getOrCreateOperatorUser } from "@/db/queries";
import { verifyAdminPassword } from "@/lib/secrets";
import { signSession, sessionCookieString } from "@/lib/session";
import { hitRateLimit, retryAfterSeconds } from "@/lib/ratelimit";
import { assertSameOrigin } from "@/lib/csrf";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import { createLogger } from "@/lib/logger";
import { isProductionEnv } from "@/lib/env";

// POST /api/auth/login (ARCH §10): CSRF gate → IP rate limit (5/10 min,
// fail-closed) → bcrypt.compare vs boot hash (constant work either way) →
// get-or-create operator row → signed session cookie.
//
// Session checks intentionally live here (requireSession/requireApiSession)
// — there is NO src/middleware.ts by design; see src/lib/session.ts.

const loginSchema = z.object({
  password: z.string().min(1).max(200),
});

const LOGIN_LIMIT = 5;
const LOGIN_WINDOW_S = 600; // 10 minutes

export async function POST(request: Request): Promise<Response> {
  const requestId = globalThis.crypto.randomUUID();
  const logger = createLogger({ requestId });

  if (!assertSameOrigin(request)) {
    return jsonError("forbidden", "origin mismatch", 403);
  }

  let client;
  try {
    client = await getDbClient();
  } catch {
    logger.error("login: database unavailable");
    return jsonError("unavailable", "database unavailable", 503);
  }

  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || "unknown";
  const rl = await hitRateLimit({
    db: client,
    bucketKey: `login:ip:${ip}`,
    limit: LOGIN_LIMIT,
    windowSeconds: LOGIN_WINDOW_S,
  });
  if (rl.kind === "db_error") {
    // fail-closed (SEC-13): limiter DB failure rejects the request
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  if (rl.kind === "limited") {
    return jsonError("rate_limited", "too many attempts, retry later", 429, {
      headers: { "retry-after": String(retryAfterSeconds(rl)) },
    });
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.error;
  }
  const parsed = loginSchema.safeParse(body.body);
  if (!parsed.success) {
    return jsonError("bad_request", "password required (string, max 200 chars)");
  }

  // bcrypt compare ALWAYS runs — comparable work on success and failure
  const valid = await verifyAdminPassword(parsed.data.password);
  if (!valid) {
    // generic message, no enumeration; password never logged
    logger.warn("login failed", { ip });
    return jsonError("unauthorized", "invalid credentials");
  }

  try {
    const db = await getDb();
    const user = await getOrCreateOperatorUser(db);
    const { value } = signSession(user.id);
    return jsonOk({ ok: true }, 200, {
      "set-cookie": sessionCookieString(value, isProductionEnv()),
    });
  } catch {
    logger.error("login: operator bootstrap failed");
    return jsonError("unavailable", "database unavailable", 503);
  }
}
