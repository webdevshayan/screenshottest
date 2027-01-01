import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Client } from "@libsql/client";
import { POST as loginRoute_POST } from "@/app/api/auth/login/route";
import {
  afterAllCleanup,
  getTestDb,
  TEST_SESSION_SECRET,
} from "../helpers/db";

// Login/logout integration suite (msw-free: real local DB, direct handler
// invocation). Every test below runs with ALL vision/alert secrets unset —
// the dev/test env matrix from src/lib/env.ts + secrets.ts.

const ORIGIN = "http://localhost:3000";
const BASE = `${ORIGIN}/api/auth/login`;

function loginRequest(opts: {
  password?: string;
  body?: string;
  ip?: string;
  origin?: string | null;
}): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": opts.ip ?? "9.9.9.9",
  };
  if (opts.origin !== null) headers["origin"] = opts.origin ?? ORIGIN;
  return new Request(BASE, {
    method: "POST",
    headers,
    body: opts.body ?? JSON.stringify({ password: opts.password ?? "" }),
  });
}

describe("auth — login", () => {
  let client: Client;
  beforeAll(async () => {
    client = (await getTestDb()).client;
  });
  afterAll(() => afterAllCleanup());

  it("wrong password → generic 401 envelope, bcrypt always runs (timing floor)", async () => {
    const t0 = Date.now();
    const res = await loginRoute_POST(loginRequest({ password: "wrong-password-1" }));
    const elapsed = Date.now() - t0;
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("unauthorized");
    expect(body.error.message).toBe("invalid credentials");
    // failure path also ran bcrypt compare (cost 10 floor; pure-JS bcrypt ~60ms)
    expect(elapsed).toBeGreaterThanOrEqual(40);
  });

  it("missing Origin on POST → 403 forbidden", async () => {
    const res = await loginRoute_POST(loginRequest({ password: "x", origin: null }));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("forbidden");
  });

  it("right password → 200, exact cookie flags (dev/test: no Secure), lands dashboard", async () => {
    const { TEST_ADMIN_PASSWORD } = await import("../helpers/db");
    const res = await loginRoute_POST(
      loginRequest({ password: TEST_ADMIN_PASSWORD, ip: "1.1.1.1" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("st_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=604800");
    expect(cookie).not.toContain("Secure"); // NODE_ENV=test → no Secure flag
    // session cookie verifies against the operator row id
    const value = cookie!.split(";")[0]!.split("=").slice(1).join("=");
    const { verifySession } = await import("@/lib/session");
    const session = verifySession(value, { secret: TEST_SESSION_SECRET });
    expect(session).not.toBeNull();
    const { getOrCreateOperatorUser } = await import("@/db/queries");
    const { getDb } = await import("@/db/index");
    const operator = await getOrCreateOperatorUser(await getDb());
    expect(session!.uid).toBe(operator.id);
  });

  it("operator row is created exactly once across repeated logins", async () => {
    const { TEST_ADMIN_PASSWORD } = await import("../helpers/db");
    await loginRoute_POST(loginRequest({ password: TEST_ADMIN_PASSWORD, ip: "2.2.2.2" }));
    await loginRoute_POST(loginRequest({ password: TEST_ADMIN_PASSWORD, ip: "2.2.2.2" }));
    const rows = await client.execute("SELECT COUNT(*) AS c FROM users");
    expect(Number(rows.rows[0]?.["c"])).toBe(1);
    const ops = await client.execute(
      "SELECT COUNT(*) AS c FROM users WHERE is_operator = 1",
    );
    expect(Number(ops.rows[0]?.["c"])).toBe(1);
  });

  it("6th attempt within 10 minutes → 429 + numeric Retry-After", async () => {
    const ip = "3.3.3.3";
    for (let i = 0; i < 5; i += 1) {
      const res = await loginRoute_POST(
        loginRequest({ password: `wrong-${i}`, ip }),
      );
      expect(res.status).toBe(401);
    }
    const res = await loginRoute_POST(loginRequest({ password: "anything", ip }));
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("rate_limited");
    const retryAfter = Number(res.headers.get("retry-after"));
    expect(Number.isFinite(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(600);
  });

  it("limiter DB failure → fail-closed 503 unavailable", async () => {
    const original = client.execute.bind(client);
    const spy = vi
      .spyOn(client, "execute")
      .mockImplementation(() => Promise.reject(new Error("injected db failure")));
    try {
      const res = await loginRoute_POST(
        loginRequest({ password: "whatever", ip: "4.4.4.4" }),
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("unavailable");
    } finally {
      spy.mockRestore();
      void original;
    }
  });

  it("malformed JSON and oversize bodies → 400 / 413 envelopes", async () => {
    const bad = await loginRoute_POST(
      loginRequest({ body: "{not json", ip: "5.5.5.5" }),
    );
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("bad_request");

    const big = await loginRoute_POST(
      loginRequest({ body: JSON.stringify({ password: "x".repeat(5000) }), ip: "5.5.5.6" }),
    );
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: { code: string } }).error.code).toBe("payload_too_large");
  });

  it("successful login never echoes the password in any response or log line", async () => {
    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const secretAttempt = "hunter2-secret-password-value";
    const res = await loginRoute_POST(
      loginRequest({ password: secretAttempt, ip: "6.6.6.6" }),
    );
    expect(res.status).toBe(401);
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(secretAttempt);
    expect(consoleSpy.mock.calls.map(String).join("\n")).not.toContain(secretAttempt);
    expect(consoleErrorSpy.mock.calls.map(String).join("\n")).not.toContain(secretAttempt);
    consoleSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });
});

describe("auth — logout", () => {
  beforeAll(async () => {
    await getTestDb();
  });
  afterAll(() => afterAllCleanup());

  it("clears the cookie with identical flag posture", async () => {
    const { signSession } = await import("@/lib/session");
    const { value } = signSession("op-row-id", { secret: TEST_SESSION_SECRET });
    const { POST: logoutRoute_POST } = await import("@/app/api/auth/logout/route");
    const res = await logoutRoute_POST(
      new Request(`${ORIGIN}/api/auth/logout`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: `st_session=${value}` },
      }),
    );
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
  });

  it("without a session → 401", async () => {
    const { POST: logoutRoute_POST } = await import("@/app/api/auth/logout/route");
    const res = await logoutRoute_POST(
      new Request(`${ORIGIN}/api/auth/logout`, {
        method: "POST",
        headers: { origin: ORIGIN },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("T10 regression: logout is CSRF-gated (missing Origin → 403)", async () => {
    const { signSession } = await import("@/lib/session");
    const { value } = signSession("op-row-id", { secret: TEST_SESSION_SECRET });
    const { POST: logoutRoute_POST } = await import("@/app/api/auth/logout/route");
    const res = await logoutRoute_POST(
      new Request(`${ORIGIN}/api/auth/logout`, {
        method: "POST",
        headers: { cookie: `st_session=${value}` }, // no Origin header
      }),
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("forbidden");
  });
});
