import { getDb, getDbClient } from "@/db";
import { getMonitorForUser } from "@/db/queries";
import { isUuidShape } from "@/schemas/monitor";
import { requireApiSession } from "@/lib/session";
import { assertSameOrigin } from "@/lib/csrf";
import { hitRateLimit } from "@/lib/ratelimit";
import { jsonError, jsonOk } from "@/lib/http";
import { runMonitorNow } from "@/lib/run/now";

// POST /api/monitors/[id]/run — manual "Run now" (BUILD_PLAN T28, ARCH §2):
// session + owner scope (foreign ≡ unknown → uniform 404), CSRF origin gate,
// rate limit 6/h PER MONITOR fail-closed (ARCH §13), 25 s watchdog, inline
// capture→store→diff→alert via runMonitorNow (body in src/lib/run/now.ts —
// route files export handlers + config only, DEV-16d). maxDuration 60 (I5).
// Success → { runId, diffId, ratio, status }; capture failure → the run row
// is recorded and the envelope surfaces capture_failed 502 synchronously.

export const maxDuration = 60;

const RUN_LIMIT_PER_H = 6;
const RUN_WINDOW_S = 3600;

interface RouteCtx {
  params: Promise<{ id: string }>;
}

function notFound(): Response {
  return jsonError("not_found", "not found");
}

export async function POST(request: Request, ctx: RouteCtx): Promise<Response> {
  // CSRF first: a cross-site POST never reaches the limiter or the pipeline
  if (!assertSameOrigin(request)) {
    return jsonError("forbidden", "origin mismatch", 403);
  }
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  const { id } = await ctx.params;
  if (!isUuidShape(id)) {
    return notFound();
  }

  let client;
  try {
    client = await getDbClient();
  } catch {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  const rl = await hitRateLimit({
    db: client,
    bucketKey: `run:monitor:${id}`,
    limit: RUN_LIMIT_PER_H,
    windowSeconds: RUN_WINDOW_S,
  });
  if (rl.kind === "db_error") {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  if (rl.kind === "limited") {
    return jsonError("rate_limited", "run-now limit reached", 429, {
      headers: { "retry-after": String(Math.max(1, rl.windowEnd - Math.floor(Date.now() / 1000))) },
    });
  }

  let db;
  try {
    db = await getDb();
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
  const monitor = await getMonitorForUser(db, id, session.uid);
  if (monitor === null) {
    return notFound();
  }

  try {
    const outcome = await runMonitorNow({ db, monitor, userId: session.uid });
    if (outcome.ok) {
      return jsonOk({
        runId: outcome.runId,
        diffId: outcome.diffId,
        ratio: outcome.ratio,
        status: outcome.runStatus,
      });
    }
    // capture failure surfaced synchronously (ARCH §13: capture_failed 502);
    // the run row is already recorded with the failure reason
    return jsonError(
      "capture_failed",
      outcome.runStatus === "timeout"
        ? "capture timed out before the watchdog budget"
        : `capture failed: ${outcome.reason}`,
      502,
    );
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}
