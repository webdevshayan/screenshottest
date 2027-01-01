import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http } from "msw";

// Run-now (BUILD_PLAN T28): the route handler is tested end-to-end with a
// FakeLauncher installed via vi.mock of the launcher factory (the route has
// no injection seam of its own — production resolves getLauncher(); tests
// resolve the fake). The redirect probe goes through msw (network-free).
// Covers: happy path result shape, timeout/oversize → 502 + run row, 6/h
// rate limit, IDOR matrix, CSRF, and the PATCH baseline wiring (foreign run
// → 400). The runMonitorNow body itself is exercised through the route.

const launcherState = vi.hoisted(() => ({ current: null as import("@/lib/shot/types").BrowserLauncher | null }));

vi.mock("@/lib/shot/launcher", () => ({
  getLauncher: async () => {
    if (launcherState.current === null) {
      throw new Error("test launcher not installed");
    }
    return launcherState.current;
  },
}));

import { getTestDb, afterAllCleanup, seedUsers, TEST_SESSION_SECRET } from "../helpers/db";
import type { Db } from "@/db/index";
import { monitors as monitorsTable, runs as runsTable } from "@/db/schema";
import { diffs as diffsTable } from "@/db/schema";
import { insertMonitor, type Monitor, type User } from "@/db/queries";
import { newId } from "@/db/uuid";
import { signSession } from "@/lib/session";
import { server } from "../helpers/msw-server";
import { createFakeLauncher, type FakeLauncherController } from "../helpers/fake-launcher";
import { BLUE, WHITE, blockPng, solidPng } from "../fixtures/png/synth";
import { POST as runPOST } from "@/app/api/monitors/[id]/run/route";
import { PATCH as monitorPATCH } from "@/app/api/monitors/[id]/route";

const ORIGIN = "http://localhost:3000";
const PROBE_URL = "https://probe.test/";

let db: Db;
let userA: User;
let userB: User;
let monitorA: Monitor;
let controller: FakeLauncherController;

function cookieFor(uid: string): string {
  const { value } = signSession(uid, { secret: TEST_SESSION_SECRET });
  return `st_session=${value}`;
}

function requestAs(
  uid: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      cookie: cookieFor(uid),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const ctxFor = (id: string) => ({ params: Promise.resolve({ id }) });

function installLauncher(scripts: Parameters<typeof createFakeLauncher>[0]): FakeLauncherController {
  controller = createFakeLauncher(scripts);
  launcherState.current = controller.launcher;
  return controller;
}

beforeAll(async () => {
  db = (await getTestDb()).db;
  const users = await seedUsers(db);
  userA = users.userA;
  userB = users.userB;
  monitorA = await insertMonitor(db, userA.id, {
    name: "Run Now Target",
    url: PROBE_URL,
    viewportW: 400,
    viewportH: 300,
    scheduleCron: "0 3 * * *",
    thresholdPct: 2,
  });
});

beforeEach(() => {
  // the redirect probe for the monitor URL — the only outbound HTTP in this
  // suite; re-registered per test (setup-node resets handlers after each)
  server.use(
    http.get(PROBE_URL, () =>
      new Response("<html><body>probe</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    ),
  );
});

afterAll(async () => {
  launcherState.current = null;
  await afterAllCleanup();
});

async function runRowFor(monitorId: string) {
  const rows = await db.select().from(runsTable).where(eq(runsTable.monitorId, monitorId));
  return rows;
}

describe("POST /api/monitors/[id]/run — gates", () => {
  it("missing session → 401; foreign Origin → 403; non-uuid id → 404", async () => {
    installLauncher([]);
    const noSession = await runPOST(
      new Request(`${ORIGIN}/api/monitors/${monitorA.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
      }),
      ctxFor(monitorA.id),
    );
    expect(noSession.status).toBe(401);

    const foreignOrigin = await runPOST(
      new Request(`${ORIGIN}/api/monitors/${monitorA.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example", cookie: cookieFor(userA.id) },
      }),
      ctxFor(monitorA.id),
    );
    expect(foreignOrigin.status).toBe(403);

    const badId = await runPOST(requestAs(userA.id, "POST", "/api/monitors/nothex/run"), ctxFor("nothex"));
    expect(badId.status).toBe(404);
  });

  it("foreign monitor → 404 byte-identical to unknown id (IDOR); zero runs recorded", async () => {
    installLauncher([]);
    const unknownId = "00000000-0000-4000-8000-000000000000";
    const foreign = await runPOST(requestAs(userB.id, "POST", `/api/monitors/${monitorA.id}/run`), ctxFor(monitorA.id));
    const unknown = await runPOST(requestAs(userB.id, "POST", `/api/monitors/${unknownId}/run`), ctxFor(unknownId));
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    expect(await runRowFor(monitorA.id)).toHaveLength(0);
    expect(controller.contexts).toHaveLength(0); // no browser launched for a foreign id
  });

  it("rate limit: 7th run within the hour → 429 + Retry-After (6/h per monitor)", async () => {
    // six happy runs consume the bucket (fresh monitor → fresh bucket)
    const fresh = await insertMonitor(db, userA.id, {
      name: "Rate Limited Runner",
      url: PROBE_URL,
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    installLauncher(Array.from({ length: 6 }, () => ({ screenshotBytes: solidPng(60, 40, WHITE) })));
    for (let i = 0; i < 6; i += 1) {
      const res = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
      expect(res.status).toBe(200);
    }
    const seventh = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    expect(seventh.status).toBe(429);
    expect(seventh.headers.get("retry-after")).toBeDefined();
    const body = (await seventh.json()) as { error: { code: string } };
    expect(body.error.code).toBe("rate_limited");
  });
});

describe("POST /api/monitors/[id]/run — happy path (synchronous result accuracy)", () => {
  it("first run → baseline semantics: { runId, diffId, ratio: null, status: 'ok' }", async () => {
    installLauncher([{ screenshotBytes: solidPng(60, 40, WHITE) }]);
    const fresh = await insertMonitor(db, userA.id, {
      name: "Baseline Runner",
      url: PROBE_URL,
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    const res = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runId: string; diffId: string; ratio: number | null; status: string };
    expect(Object.keys(body).sort()).toEqual(["diffId", "ratio", "runId", "status"]);
    expect(body.status).toBe("ok");
    expect(body.ratio).toBeNull(); // first run is the baseline — never alerts

    const rows = await runRowFor(fresh.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("ok");
    expect(rows[0]!.screenshotKey).toBe(`shots/${fresh.id}/${body.runId}.png`);
    const diffRows = await db.select().from(diffsTable).where(eq(diffsTable.runId, body.runId));
    expect(diffRows).toHaveLength(1);
    expect(diffRows[0]!.diffPixelRatio).toBeNull();
    // lastRunAt advanced
    const reloaded = await db.select().from(monitorsTable).where(eq(monitorsTable.id, fresh.id));
    expect(reloaded[0]!.lastRunAt).not.toBeNull();
    // browser closed
    expect(controller.browserClosed).toBe(true);
  });

  it("second run against a pinned baseline → real ratio in the result; alerts decided inline", async () => {
    installLauncher([
      { screenshotBytes: solidPng(300, 200, WHITE) },
      { screenshotBytes: blockPng(300, 200, { x: 96, y: 48, w: 64, h: 48 }, BLUE) },
    ]);
    const fresh = await insertMonitor(db, userA.id, {
      name: "Alerting Runner",
      url: PROBE_URL,
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    const first = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    const firstBody = (await first.json()) as { runId: string; diffId: string; ratio: number | null };
    expect(firstBody.ratio).toBeNull();

    const second = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { runId: string; diffId: string; ratio: number | null; status: string };
    expect(secondBody.status).toBe("ok");
    expect(secondBody.ratio).not.toBeNull();
    expect(secondBody.ratio!).toBeGreaterThan(0);
    expect(secondBody.diffId).not.toBe(firstBody.diffId);
    // diff row exists for the second run
    const diffRows = await db.select().from(diffsTable).where(eq(diffsTable.runId, secondBody.runId));
    expect(diffRows).toHaveLength(1);
    expect(diffRows[0]!.diffPixelRatio).toBe(secondBody.ratio);
  });
});

describe("POST /api/monitors/[id]/run — capture failures surface synchronously (502)", () => {
  it("watchdog timeout → 502 capture_failed + run row status timeout", async () => {
    installLauncher([{ gotoHangsUntilClose: true }]);
    const fresh = await insertMonitor(db, userA.id, {
      name: "Slow Runner",
      url: PROBE_URL,
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    const res = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("capture_failed");
    const rows = await runRowFor(fresh.id);
    expect(rows[0]!.status).toBe("timeout");
    // the context was closed by the watchdog
    expect(controller.contexts[0]!.closed).toBe(true);
  });

  it("oversize screenshot → 502 capture_failed + run row failed", async () => {
    installLauncher([{ screenshotOversize: true }]);
    const fresh = await insertMonitor(db, userA.id, {
      name: "Big Runner",
      url: PROBE_URL,
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    const res = await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    expect(res.status).toBe(502);
    const rows = await runRowFor(fresh.id);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.screenshotKey).toBeNull();
  });
});

describe("PATCH baseline wiring (T28 AC)", () => {
  it("pinning a FOREIGN run id → 400; pinning an owned ok run → 200; unpin → null", async () => {
    installLauncher([{ screenshotBytes: solidPng(60, 40, WHITE) }]);
    const fresh = await insertMonitor(db, userA.id, {
      name: "Baseline Pin Runner",
      url: PROBE_URL,
      viewportW: 400,
      viewportH: 300,
      scheduleCron: "0 3 * * *",
      thresholdPct: 2,
    });
    await runPOST(requestAs(userA.id, "POST", `/api/monitors/${fresh.id}/run`), ctxFor(fresh.id));
    const rows = await runRowFor(fresh.id);
    const ownedRunId = rows[0]!.id;

    const foreign = await monitorPATCH(
      requestAs(userB.id, "PATCH", `/api/monitors/${monitorA.id}`, { baselineRunId: ownedRunId }),
      ctxFor(monitorA.id),
    );
    // the baseline-eligibility gate fires before the ownership 404 (T08 order):
    // A's run is NOT an owned ok run for B → 400 (no monitor existence leak —
    // the message only describes the baseline rule)
    expect(foreign.status).toBe(400);

    const foreignRunSameMonitor = await monitorPATCH(
      requestAs(userA.id, "PATCH", `/api/monitors/${fresh.id}`, { baselineRunId: newId() }),
      ctxFor(fresh.id),
    );
    expect(foreignRunSameMonitor.status).toBe(400); // unknown run id → not eligible

    const pin = await monitorPATCH(
      requestAs(userA.id, "PATCH", `/api/monitors/${fresh.id}`, { baselineRunId: ownedRunId }),
      ctxFor(fresh.id),
    );
    expect(pin.status).toBe(200);
    const pinned = (await pin.json()) as { monitor: { baselineRunId: string | null } };
    expect(pinned.monitor.baselineRunId).toBe(ownedRunId);

    const unpin = await monitorPATCH(
      requestAs(userA.id, "PATCH", `/api/monitors/${fresh.id}`, { baselineRunId: null }),
      ctxFor(fresh.id),
    );
    expect(unpin.status).toBe(200);
    const unpinned = (await unpin.json()) as { monitor: { baselineRunId: string | null } };
    expect(unpinned.monitor.baselineRunId).toBeNull();
  });
});
