import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/index";
import { POST as monitorsPOST, GET as monitorsGET } from "@/app/api/monitors/route";
import {
  GET as monitorGET,
  PATCH as monitorPATCH,
  DELETE as monitorDELETE,
} from "@/app/api/monitors/[id]/route";
import {
  afterAllCleanup,
  getTestDb,
  seedMonitorChain,
  seedUsers,
  TEST_SESSION_SECRET,
} from "../helpers/db";
import { signSession } from "@/lib/session";

// IDOR MATRIX — part 1 (SEC-04): user B (seeded directly, never via the app)
// acts on user A's monitor across every verb. Foreign ids answer the
// byte-identical 404 envelope and zero rows are touched. Each POST uses a
// distinct IP bucket so the 10/h create limiter never cross-contaminates.

const ORIGIN = "http://localhost:3000";

describe("monitors — owner-scoped CRUD (IDOR matrix part 1)", () => {
  let db: Db;
  let userAId: string;
  let userBId: string;
  let monitorAId: string;
  const unknownId = "00000000-0000-4000-8000-000000000000";

  function cookieFor(uid: string): string {
    const { value } = signSession(uid, { secret: TEST_SESSION_SECRET });
    return `st_session=${value}`;
  }

  function requestAs(
    uid: string,
    method: string,
    path: string,
    body?: unknown,
    ip = "7.7.7.9",
  ): Request {
    return new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": ip,
        cookie: cookieFor(uid),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  function requestWith(
    headers: Record<string, string>,
    method: string,
    path: string,
    body?: unknown,
  ): Request {
    return new Request(`${ORIGIN}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const ctxFor = (id: string) => ({ params: Promise.resolve({ id }) });

  const createBody = (url: string, extra: Record<string, unknown> = {}): unknown => ({
    url,
    viewportW: 1280,
    viewportH: 720,
    scheduleCron: "0 3 * * *",
    thresholdPct: 2,
    ...extra,
  });

  beforeAll(async () => {
    db = (await getTestDb()).db;
    const { userA, userB } = await seedUsers(db);
    userAId = userA.id;
    userBId = userB.id;
    const created = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("https://example.com"), "7.7.7.1"),
    );
    expect(created.status).toBe(201);
    const body = (await created.json()) as { monitor: { id: string } };
    monitorAId = body.monitor.id;
  });
  afterAll(() => afterAllCleanup());

  it("foreign GET → 404 byte-identical to unknown-id GET; zero rows touched", async () => {
    const foreign = await monitorGET(
      requestAs(userBId, "GET", `/api/monitors/${monitorAId}`),
      ctxFor(monitorAId),
    );
    const unknown = await monitorGET(
      requestAs(userBId, "GET", `/api/monitors/${unknownId}`),
      ctxFor(unknownId),
    );
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    const stillThere = await monitorGET(
      requestAs(userAId, "GET", `/api/monitors/${monitorAId}`),
      ctxFor(monitorAId),
    );
    expect(stillThere.status).toBe(200);
  });

  it("foreign PATCH → 404 byte-identical; row content unchanged", async () => {
    const foreign = await monitorPATCH(
      requestAs(userBId, "PATCH", `/api/monitors/${monitorAId}`, { name: "hacked" }),
      ctxFor(monitorAId),
    );
    const unknown = await monitorPATCH(
      requestAs(userBId, "PATCH", `/api/monitors/${unknownId}`, { name: "hacked" }),
      ctxFor(unknownId),
    );
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    const check = await monitorGET(
      requestAs(userAId, "GET", `/api/monitors/${monitorAId}`),
      ctxFor(monitorAId),
    );
    const view = (await check.json()) as { monitor: { name: string } };
    expect(view.monitor.name).not.toBe("hacked");
  });

  it("foreign DELETE → 404 byte-identical; row still exists", async () => {
    const foreign = await monitorDELETE(
      requestAs(userBId, "DELETE", `/api/monitors/${monitorAId}`),
      ctxFor(monitorAId),
    );
    const unknown = await monitorDELETE(
      requestAs(userBId, "DELETE", `/api/monitors/${unknownId}`),
      ctxFor(unknownId),
    );
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    const stillThere = await monitorGET(
      requestAs(userAId, "GET", `/api/monitors/${monitorAId}`),
      ctxFor(monitorAId),
    );
    expect(stillThere.status).toBe(200);
  });

  it("list is scoped: B never sees A's monitors", async () => {
    const res = await monitorsGET(requestAs(userBId, "GET", "/api/monitors"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { monitors: Array<{ id: string }> };
    expect(body.monitors.some((m) => m.id === monitorAId)).toBe(false);
    const aRes = await monitorsGET(requestAs(userAId, "GET", "/api/monitors"));
    const aBody = (await aRes.json()) as { monitors: Array<{ id: string }> };
    expect(aBody.monitors.some((m) => m.id === monitorAId)).toBe(true);
  });

  it("POST always scopes the owner from the session (never the body)", async () => {
    const res = await monitorsPOST(
      requestAs(
        userBId,
        "POST",
        "/api/monitors",
        createBody("https://b-owner.example.com", {
          userId: userAId, // hostile field — must be ignored (stripped)
        }),
        "7.7.7.2",
      ),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { monitor: { id: string } };
    const res2 = await monitorsGET(requestAs(userBId, "GET", "/api/monitors"));
    const list = (await res2.json()) as { monitors: Array<{ id: string }> };
    expect(list.monitors.some((m) => m.id === body.monitor.id)).toBe(true);
  });

  it("unauthenticated requests → 401 on every verb", async () => {
    const bare = (method: string, path: string, withBody: boolean): Request =>
      requestWith({ origin: ORIGIN }, method, path, withBody ? { name: "x" } : undefined);
    expect((await monitorsGET(bare("GET", "/api/monitors", false))).status).toBe(401);
    expect((await monitorsPOST(bare("POST", "/api/monitors", true))).status).toBe(401);
    expect(
      (await monitorGET(bare("GET", `/api/monitors/${monitorAId}`, false), ctxFor(monitorAId)))
        .status,
    ).toBe(401);
    expect(
      (await monitorPATCH(bare("PATCH", `/api/monitors/${monitorAId}`, true), ctxFor(monitorAId)))
        .status,
    ).toBe(401);
    expect(
      (await monitorDELETE(bare("DELETE", `/api/monitors/${monitorAId}`, false), ctxFor(monitorAId)))
        .status,
    ).toBe(401);
  });

  it("CSRF: foreign Origin on POST/PATCH/DELETE → 403", async () => {
    const evilHeaders = (uid: string): Record<string, string> => ({
      origin: "http://evil.example.com",
      "x-forwarded-for": "7.7.7.3",
      cookie: cookieFor(uid),
    });
    const crossPost = await monitorsPOST(
      requestWith(evilHeaders(userAId), "POST", "/api/monitors", createBody("https://x.example.com")),
    );
    expect(crossPost.status).toBe(403);
    const crossPatch = await monitorPATCH(
      requestWith(evilHeaders(userAId), "PATCH", `/api/monitors/${monitorAId}`, { name: "evil" }),
      ctxFor(monitorAId),
    );
    expect(crossPatch.status).toBe(403);
    const crossDelete = await monitorDELETE(
      requestWith(evilHeaders(userAId), "DELETE", `/api/monitors/${monitorAId}`),
      ctxFor(monitorAId),
    );
    expect(crossDelete.status).toBe(403);
  });

  it("PATCH baselineRunId accepts only an OWNED ok run (400 otherwise)", async () => {
    const chainA = await seedMonitorChain(db, userAId);
    const chainB = await seedMonitorChain(db, userBId);

    const pin = await monitorPATCH(
      requestAs(userAId, "PATCH", `/api/monitors/${monitorAId}`, { baselineRunId: chainA.runId }),
      ctxFor(monitorAId),
    );
    expect(pin.status).toBe(200);
    const pinned = (await pin.json()) as { monitor: { baselineRunId: string | null } };
    expect(pinned.monitor.baselineRunId).toBe(chainA.runId);

    const foreignPin = await monitorPATCH(
      requestAs(userAId, "PATCH", `/api/monitors/${monitorAId}`, { baselineRunId: chainB.runId }),
      ctxFor(monitorAId),
    );
    expect(foreignPin.status).toBe(400);

    const unknownPin = await monitorPATCH(
      requestAs(userAId, "PATCH", `/api/monitors/${monitorAId}`, { baselineRunId: unknownId }),
      ctxFor(monitorAId),
    );
    expect(unknownPin.status).toBe(400);

    const unpin = await monitorPATCH(
      requestAs(userAId, "PATCH", `/api/monitors/${monitorAId}`, { baselineRunId: null }),
      ctxFor(monitorAId),
    );
    expect(unpin.status).toBe(200);
    const unpinned = (await unpin.json()) as { monitor: { baselineRunId: string | null } };
    expect(unpinned.monitor.baselineRunId).toBeNull();
  });

  it("PATCH pause/resume round-trips", async () => {
    const pause = await monitorPATCH(
      requestAs(userAId, "PATCH", `/api/monitors/${monitorAId}`, { status: "paused" }),
      ctxFor(monitorAId),
    );
    expect(pause.status).toBe(200);
    expect(((await pause.json()) as { monitor: { status: string } }).monitor.status).toBe("paused");
    const resume = await monitorPATCH(
      requestAs(userAId, "PATCH", `/api/monitors/${monitorAId}`, { status: "active" }),
      ctxFor(monitorAId),
    );
    expect(((await resume.json()) as { monitor: { status: string } }).monitor.status).toBe("active");
  });

  it("create validation: hostile URLs and bad numbers → 400 (rule messages, no echo)", async () => {
    const bad = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("javascript:alert(document.domain)"), "7.7.7.4"),
    );
    expect(bad.status).toBe(400);
    const raw = await bad.text();
    expect(raw).not.toContain("alert(document.domain)");
    expect(JSON.parse(raw)).toHaveProperty("error");

    const zeroThreshold = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("https://example.org", { thresholdPct: 0 }), "7.7.7.5"),
    );
    expect(zeroThreshold.status).toBe(400);

    const badCron = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("https://example.org", { scheduleCron: "0 3 * * * *" }), "7.7.7.6"),
    );
    expect(badCron.status).toBe(400);
  });

  it("SSRF gate: private-IP target rejected at create; allowlisted fixture host accepted", async () => {
    // helper sets SCREENSHOT_ALLOWLIST_HOSTS=127.0.0.1 (E2E fixture posture)
    const metadata = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("http://169.254.169.254/latest/meta-data"), "7.7.7.7"),
    );
    expect(metadata.status).toBe(400);
    expect(await metadata.text()).toContain("private/reserved");

    const loopback = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("http://127.0.0.1:8080/v1"), "7.7.7.8"),
    );
    expect(loopback.status).toBe(201);
    const created = (await loopback.json()) as { monitor: { id: string } };
    const del = await monitorDELETE(
      requestAs(userAId, "DELETE", `/api/monitors/${created.monitor.id}`),
      ctxFor(created.monitor.id),
    );
    expect(del.status).toBe(200);
  });

  it("POST create is rate-limited 10/h per IP (429 + Retry-After, fail-closed 503 on limiter error)", async () => {
    const ip = "8.8.8.8";
    let limited: Response | null = null;
    for (let i = 0; i < 12; i += 1) {
      const res = await monitorsPOST(
        requestAs(userAId, "POST", "/api/monitors", createBody(`https://rate-test-${i}.example.com`), ip),
      );
      if (res.status === 429) {
        limited = res;
        break;
      }
    }
    expect(limited).not.toBeNull();
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    const { getDbClient } = await import("@/db/index");
    const client = await getDbClient();
    const spy = vi
      .spyOn(client, "execute")
      .mockImplementation(() => Promise.reject(new Error("injected limiter failure")));
    try {
      const res = await monitorsPOST(
        requestAs(userAId, "POST", "/api/monitors", createBody("https://failclosed.example.com"), "8.8.8.9"),
      );
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unavailable");
    } finally {
      spy.mockRestore();
    }
  });

  it("owner can delete own monitor", async () => {
    const created = await monitorsPOST(
      requestAs(userAId, "POST", "/api/monitors", createBody("https://delete-me.example.com"), "7.7.7.10"),
    );
    expect(created.status).toBe(201);
    const body = (await created.json()) as { monitor: { id: string } };
    const del = await monitorDELETE(
      requestAs(userAId, "DELETE", `/api/monitors/${body.monitor.id}`),
      ctxFor(body.monitor.id),
    );
    expect(del.status).toBe(200);
    const gone = await monitorGET(
      requestAs(userAId, "GET", `/api/monitors/${body.monitor.id}`),
      ctxFor(body.monitor.id),
    );
    expect(gone.status).toBe(404);
  });
});
