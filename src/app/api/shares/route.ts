import { getDb, getDbClient } from "@/db";
import {
  deleteShareBySlug,
  getOwnedDiffForUser,
  getShareForDiff,
  insertShare,
} from "@/db/queries";
import { firstIssueMessage } from "@/schemas/monitor";
import { ShareCreateSchema, ShareRevokeSchema } from "@/schemas/share";
import { getAppUrl } from "@/lib/env";
import { requireApiSession } from "@/lib/session";
import { assertSameOrigin } from "@/lib/csrf";
import { hitRateLimit } from "@/lib/ratelimit";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";

// POST   /api/shares — create/return the share for an OWNED diff (one share
//                     per diff — upsert semantics; 201 created / 200 existing)
// DELETE /api/shares — revoke by slug (owner-scoped join; the page 404s after)
//
// Auth: session + owner scope (SEC-04 — a foreign diffId is indistinguishable
// from unknown). Rate limit 20/h per session per verb, fail-closed (ARCH §13;
// DEV-25: revoke shares the POST's 20/h posture with its own bucket — the
// §13 table lists POST only).

const SHARES_LIMIT_PER_H = 20;
const SHARES_WINDOW_S = 3600;

async function limitGate(
  request: Request,
  uid: string,
  action: "post" | "delete",
): Promise<Response | null> {
  if (!assertSameOrigin(request)) {
    return jsonError("forbidden", "origin mismatch", 403);
  }
  let client;
  try {
    client = await getDbClient();
  } catch {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  const rl = await hitRateLimit({
    db: client,
    bucketKey: `shares:${action}:${uid}`,
    limit: SHARES_LIMIT_PER_H,
    windowSeconds: SHARES_WINDOW_S,
  });
  if (rl.kind === "db_error") {
    return jsonError("unavailable", "rate limiter unavailable", 503);
  }
  if (rl.kind === "limited") {
    return jsonError("rate_limited", "share limit reached", 429, {
      headers: { "retry-after": String(Math.max(1, rl.windowEnd - Math.floor(Date.now() / 1000))) },
    });
  }
  return null;
}

function shareResponse(slug: string, status: number): Response {
  return jsonOk({ slug, url: `${getAppUrl()}/d/${slug}` }, status);
}

export async function POST(request: Request): Promise<Response> {
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  const gate = await limitGate(request, session.uid, "post");
  if (gate !== null) {
    return gate;
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.error;
  }
  const parsed = ShareCreateSchema.safeParse(body.body);
  if (!parsed.success) {
    return jsonError("bad_request", firstIssueMessage(parsed.error));
  }

  try {
    const db = await getDb();
    // owner scope IS the query (SEC-04): a foreign diff is a uniform 404
    const diff = await getOwnedDiffForUser(db, parsed.data.diffId, session.uid);
    if (diff === null) {
      return jsonError("not_found", "not found");
    }
    const existing = await getShareForDiff(db, diff.id);
    if (existing !== null) {
      return shareResponse(existing.slug, 200);
    }
    const share = await insertShare(db, diff.id);
    return shareResponse(share.slug, 201);
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const session = requireApiSession(request);
  if (session === null) {
    return jsonError("unauthorized", "invalid session");
  }
  const gate = await limitGate(request, session.uid, "delete");
  if (gate !== null) {
    return gate;
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.error;
  }
  const parsed = ShareRevokeSchema.safeParse(body.body);
  if (!parsed.success) {
    return jsonError("bad_request", firstIssueMessage(parsed.error));
  }

  try {
    const db = await getDb();
    const deleted = await deleteShareBySlug(db, parsed.data.slug, session.uid);
    if (!deleted) {
      return jsonError("not_found", "not found");
    }
    return jsonOk({ ok: true });
  } catch {
    return jsonError("unavailable", "database unavailable", 503);
  }
}
