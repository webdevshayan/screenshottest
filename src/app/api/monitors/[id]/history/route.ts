import { getDb, getDbClient } from "@/db";
import { getMonitorForUser, listHistoryForMonitor } from "@/db/queries";
import { isUuidShape } from "@/schemas/monitor";
import { requireApiSession } from "@/lib/session";
import { hitRateLimit } from "@/lib/ratelimit";
import { jsonError, jsonOk } from "@/lib/http";

// GET /api/monitors/[id]/history — trend data for an OWNED monitor
// (ARCHITECTURE §11, SEC-04): last 50 runs left-joined with their diffs, ASC
// by time. Shape is stable: [{ runId, startedAt, diffRatio, thresholdPct,
// runStatus }] (startedAt ISO). Foreign id → the byte-identical 404 envelope
// (IDOR matrix part 2). Rate limit 60/h per session, fail-closed (ARCH §13).

const HISTORY_LIMIT = 50;
const HISTORY_LIMIT_PER_H = 60;
const HISTORY_WINDOW_S = 3600;

interface RouteCtx {
  params: Promise<{ id: string }>;
}

function notFound(): Response {
  return jsonError("not_found", "not found");
}

export async function GET(request: Request, ctx: RouteCtx): Promise<Response> {
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  const { id } = await ctx.params;
  if (!isUuidShape(id)) {
    return notFound();
  }

  // rate limit BEFORE the lookup (fail-closed — ARCH §13)
  let client;
  try {
    client = await getDbClient();
  } catch {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  const rl = await hitRateLimit({
    db: client,
    bucketKey: `history:session:${session.uid}`,
    limit: HISTORY_LIMIT_PER_H,
    windowSeconds: HISTORY_WINDOW_S,
  });
  if (rl.kind === "db_error") {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  if (rl.kind === "limited") {
    return jsonError("rate_limited", "history limit reached", 429, {
      headers: { "retry-after": String(Math.max(1, rl.windowEnd - Math.floor(Date.now() / 1000))) },
    });
  }

  try {
    const db = await getDb();
    const monitor = await getMonitorForUser(db, id, session.uid);
    if (monitor === null) {
      return notFound();
    }
    const rows = await listHistoryForMonitor(db, id, session.uid, HISTORY_LIMIT);
    return jsonOk({
      history: rows.map((row) => ({
        runId: row.runId,
        startedAt: row.startedAt.toISOString(),
        diffRatio: row.diffRatio,
        thresholdPct: row.thresholdPct,
        runStatus: row.runStatus,
      })),
    });
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}
