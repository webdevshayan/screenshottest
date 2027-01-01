import { getDb, getDbClient } from "@/db";
import {
  deleteMonitorForUser,
  getMonitorForUser,
  getOwnedOkRunForUser,
  updateMonitorForUser,
} from "@/db/queries";
import { MonitorUpdateSchema, firstIssueMessage, isUuidShape } from "@/schemas/monitor";
import { requireApiSession } from "@/lib/session";
import { assertSameOrigin } from "@/lib/csrf";
import { hitRateLimit } from "@/lib/ratelimit";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import { serializeMonitor } from "@/lib/monitor-view";

// GET / PATCH / DELETE for a single monitor — OWNER-SCOPED (SEC-04):
// every query filters WHERE id = ? AND user_id = ?, so a foreign id is
// indistinguishable from an unknown id: both answer the byte-identical 404
// envelope (no existence leak). Rate limit: 30/h per session for mutations,
// fail-closed (ARCH §13).

const MUTATION_LIMIT = 30;
const MUTATION_WINDOW_S = 3600;

interface RouteCtx {
  params: Promise<{ id: string }>;
}

function notFound(): Response {
  return jsonError("not_found", "not found");
}

async function mutationGate(
  request: Request,
  uid: string,
  action: "patch" | "delete",
): Promise<Response | null> {
  if (!assertSameOrigin(request)) {
    return jsonError("forbidden", "origin mismatch", 403);
  }
  let client;
  try {
    client = await getDbClient();
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
  const rl = await hitRateLimit({
    db: client,
    bucketKey: `monitors:${action}:${uid}`,
    limit: MUTATION_LIMIT,
    windowSeconds: MUTATION_WINDOW_S,
  });
  if (rl.kind === "db_error") {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  if (rl.kind === "limited") {
    return jsonError("rate_limited", "monitor mutation limit reached", 429, {
      headers: { "retry-after": String(Math.max(1, rl.windowEnd - Math.floor(Date.now() / 1000))) },
    });
  }
  return null;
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
  try {
    const db = await getDb();
    const monitor = await getMonitorForUser(db, id, session.uid);
    if (monitor === null) {
      return notFound();
    }
    return jsonOk({ monitor: serializeMonitor(monitor) });
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}

export async function PATCH(request: Request, ctx: RouteCtx): Promise<Response> {
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  const { id } = await ctx.params;
  if (!isUuidShape(id)) {
    return notFound();
  }
  const gate = await mutationGate(request, session.uid, "patch");
  if (gate !== null) {
    return gate;
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.error;
  }
  const parsed = MonitorUpdateSchema.safeParse(body.body);
  if (!parsed.success) {
    return jsonError("bad_request", firstIssueMessage(parsed.error));
  }

  try {
    const db = await getDb();

    // baseline pin: only an OWNED ok run is acceptable (SEC-04 / D12)
    if (parsed.data.baselineRunId !== undefined && parsed.data.baselineRunId !== null) {
      const run = await getOwnedOkRunForUser(db, parsed.data.baselineRunId, session.uid);
      if (run === null) {
        return jsonError("bad_request", "baseline run not found or not eligible");
      }
    }

    const monitor = await updateMonitorForUser(db, id, session.uid, parsed.data);
    if (monitor === null) {
      return notFound();
    }
    return jsonOk({ monitor: serializeMonitor(monitor) });
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}

export async function DELETE(request: Request, ctx: RouteCtx): Promise<Response> {
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  const { id } = await ctx.params;
  if (!isUuidShape(id)) {
    return notFound();
  }
  const gate = await mutationGate(request, session.uid, "delete");
  if (gate !== null) {
    return gate;
  }
  try {
    const db = await getDb();
    const deleted = await deleteMonitorForUser(db, id, session.uid);
    if (!deleted) {
      return notFound();
    }
    return jsonOk({ ok: true });
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}

// NOTE: monitor URL is immutable in this phase — UpdateMonitorPatch has no
// url field — so only create runs the SSRF validateTarget gate. URL edits
// (and re-validation) arrive with the capture phase.
