import { getDb, getDbClient } from "@/db";
import { insertMonitor, listMonitorsForUser } from "@/db/queries";
import { MonitorCreateSchema, firstIssueMessage } from "@/schemas/monitor";
import { validateTarget } from "@/lib/ssrf";
import { requireApiSession } from "@/lib/session";
import { assertSameOrigin } from "@/lib/csrf";
import { hitRateLimit } from "@/lib/ratelimit";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import { serializeMonitor } from "@/lib/monitor-view";

// GET  /api/monitors — list own monitors (WHERE user_id = session.uid)
// POST /api/monitors — create (zod → SSRF validateTarget → insert, owner-scoped)
// Rate limit: 10/h per IP, fail-closed (ARCH §13).

const CREATE_LIMIT = 10;
const CREATE_WINDOW_S = 3600;

export async function GET(request: Request): Promise<Response> {
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  try {
    const db = await getDb();
    const monitors = await listMonitorsForUser(db, session.uid);
    return jsonOk({ monitors: monitors.map(serializeMonitor) });
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}

export async function POST(request: Request): Promise<Response> {
  // CSRF first: a cross-site POST never reaches the limiter or the DB
  if (!assertSameOrigin(request)) {
    return jsonError("forbidden", "origin mismatch", 403);
  }
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }

  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || "unknown";
  let client;
  try {
    client = await getDbClient();
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
  const rl = await hitRateLimit({
    db: client,
    bucketKey: `monitors:ip:${ip}`,
    limit: CREATE_LIMIT,
    windowSeconds: CREATE_WINDOW_S,
  });
  if (rl.kind === "db_error") {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  if (rl.kind === "limited") {
    return jsonError("rate_limited", "monitor creation limit reached", 429, {
      headers: { "retry-after": String(Math.max(1, rl.windowEnd - Math.floor(Date.now() / 1000))) },
    });
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.error;
  }
  const parsed = MonitorCreateSchema.safeParse(body.body);
  if (!parsed.success) {
    return jsonError("bad_request", firstIssueMessage(parsed.error));
  }

  const target = await validateTarget(parsed.data.url);
  if (!target.ok) {
    // rule-describing message; never echoes the URL
    return jsonError("bad_request", `target rejected: ${target.reason}`);
  }

  try {
    const db = await getDb();
    const monitor = await insertMonitor(db, {
      userId: session.uid,
      name: parsed.data.name,
      url: parsed.data.url,
      viewportW: parsed.data.viewportW,
      viewportH: parsed.data.viewportH,
      scheduleCron: parsed.data.scheduleCron,
      thresholdPct: parsed.data.thresholdPct,
    });
    return jsonOk({ monitor: serializeMonitor(monitor) }, 201);
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}
