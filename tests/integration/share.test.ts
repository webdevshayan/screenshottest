import { renderToString } from "react-dom/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDb, afterAllCleanup, seedMonitorChain, seedUsers, TEST_SESSION_SECRET } from "../helpers/db";
import type { Db } from "@/db/index";
import { getShareForDiff, getShareViewBySlug, type Monitor, type User } from "@/db/queries";
import { shares } from "@/db/schema";
import { newId } from "@/db/uuid";
import { signSession } from "@/lib/session";
import { isValidShareSlug } from "@/lib/slug";
import { POST as sharesPOST, DELETE as sharesDELETE } from "@/app/api/shares/route";
import ShareViewPage from "@/app/d/[slug]/page";

// Share lifecycle (BUILD_PLAN T27, SEC-04 IDOR matrix part 3, SEC-11): create
// (upsert-one-per-diff), owner scoping (foreign diffId ≡ unknown, byte-equal
// 404), revoke kills the page, rendered public HTML contains ONLY minted
// /api/storage/ URLs (SEC-03 continuation).

const ORIGIN = "http://localhost:3000";

let db: Db;
let userA: User;
let userB: User;
let chainA: { monitor: Monitor; runId: string; diffId: string; shareId: string };
let chainB: { monitor: Monitor; runId: string; diffId: string; shareId: string };

function cookieFor(uid: string): string {
  const { value } = signSession(uid, { secret: TEST_SESSION_SECRET });
  return `st_session=${value}`;
}

function requestAs(
  uid: string,
  method: string,
  body?: unknown,
  ip = "8.8.8.9",
): Request {
  return new Request(`${ORIGIN}/api/shares`, {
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

beforeAll(async () => {
  db = (await getTestDb()).db;
  const users = await seedUsers(db);
  userA = users.userA;
  userB = users.userB;
  chainA = await seedMonitorChain(db, userA.id, { name: "Shared Monitor", url: "https://shared.example.com" });
  chainB = await seedMonitorChain(db, userB.id, { name: "B Monitor", url: "https://b-only.example.com" });
  // drop the seed helper's filler shares so the create tests see real 201s
  await db.delete(shares).where(eq(shares.id, chainA.shareId));
  await db.delete(shares).where(eq(shares.id, chainB.shareId));
});

afterAll(() => afterAllCleanup());

describe("POST /api/shares — create (upsert one per diff)", () => {
  it("creates a share with a 22-char unguessable slug and the public URL", async () => {
    const res = await sharesPOST(requestAs(userA.id, "POST", { diffId: chainA.diffId }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { slug: string; url: string };
    expect(isValidShareSlug(body.slug)).toBe(true);
    expect(body.url).toBe(`${ORIGIN}/d/${body.slug}`);
    expect(body.url).not.toContain("/api/");
  });

  it("user B can still share their OWN diff (owner scope is per-user, not a global deny)", async () => {
    const res = await sharesPOST(requestAs(userB.id, "POST", { diffId: chainB.diffId }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { slug: string };
    expect(isValidShareSlug(body.slug)).toBe(true);
  });

  it("second POST for the same diff returns the SAME slug (one share per diff)", async () => {
    const first = await sharesPOST(requestAs(userA.id, "POST", { diffId: chainA.diffId }));
    const second = await sharesPOST(requestAs(userA.id, "POST", { diffId: chainA.diffId }));
    expect(second.status).toBe(200);
    const firstBody = (await first.json()) as { slug: string };
    const secondBody = (await second.json()) as { slug: string };
    expect(secondBody.slug).toBe(firstBody.slug);
  });
});

describe("IDOR matrix — shares (SEC-04)", () => {
  const unknownDiffId = "00000000-0000-4000-8000-000000000000";

  it("user B creating a share for A's diff → 404 byte-identical to unknown diff", async () => {
    const foreign = await sharesPOST(requestAs(userB.id, "POST", { diffId: chainA.diffId }));
    const unknown = await sharesPOST(requestAs(userB.id, "POST", { diffId: unknownDiffId }));
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    // A's share row untouched
    expect(await getShareForDiff(db, chainA.diffId)).not.toBeNull();
  });

  it("malformed body → 400; oversized → 413; missing session → 401; foreign Origin → 403", async () => {
    const bad = await sharesPOST(requestAs(userA.id, "POST", { diffId: "not-a-uuid" }));
    expect(bad.status).toBe(400);
    const big = await sharesPOST(
      new Request(`${ORIGIN}/api/shares`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookieFor(userA.id) },
        body: JSON.stringify({ diffId: chainA.diffId, junk: "x".repeat(5000) }),
      }),
    );
    expect(big.status).toBe(413);
    const noSession = await sharesPOST(
      new Request(`${ORIGIN}/api/shares`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ diffId: chainA.diffId }),
      }),
    );
    expect(noSession.status).toBe(401);
    const foreignOrigin = await sharesPOST(
      new Request(`${ORIGIN}/api/shares`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example", cookie: cookieFor(userA.id) },
        body: JSON.stringify({ diffId: chainA.diffId }),
      }),
    );
    expect(foreignOrigin.status).toBe(403);
  });

  it("rate limit 20/h per session → 21st POST 429 with Retry-After (dedicated uid)", async () => {
    const uid = newId();
    let last: Response | null = null;
    for (let i = 0; i < 21; i += 1) {
      last = await sharesPOST(requestAs(uid, "POST", { diffId: unknownDiffId }));
    }
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBeDefined();
  });
});

describe("DELETE /api/shares — revoke", () => {
  it("owner revokes by slug → ok; foreign slug → 404 byte-identical to unknown", async () => {
    const created = await sharesPOST(requestAs(userA.id, "POST", { diffId: chainA.diffId }));
    const { slug } = (await created.json()) as { slug: string };

    const foreign = await sharesDELETE(requestAs(userB.id, "DELETE", { slug }));
    const unknown = await sharesDELETE(requestAs(userB.id, "DELETE", { slug: "zzzzzzzzzzzzzzzzzzzzzz" }));
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());

    const ok = await sharesDELETE(requestAs(userA.id, "DELETE", { slug }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    // gone: view lookup returns null (page would 404)
    expect(await getShareViewBySlug(db, slug)).toBeNull();
  });

  it("malformed slug → 400; rate limit 20/h (dedicated uid)", async () => {
    const bad = await sharesDELETE(requestAs(userA.id, "DELETE", { slug: "short" }));
    expect(bad.status).toBe(400);
    const uid = newId();
    let last: Response | null = null;
    for (let i = 0; i < 21; i += 1) {
      last = await sharesDELETE(requestAs(uid, "DELETE", { slug: "zzzzzzzzzzzzzzzzzzzzzz" }));
    }
    expect(last!.status).toBe(429);
  });
});

describe("public /d/[slug] page (server-rendered)", () => {
  it("renders the trio via minted expiring URLs only — never raw storage URLs", async () => {
    const created = await sharesPOST(requestAs(userA.id, "POST", { diffId: chainA.diffId }));
    const { slug } = (await created.json()) as { slug: string };

    const html = renderToString(await ShareViewPage({ params: Promise.resolve({ slug }) }));
    // zero raw storage hosts; images only through the minted HMAC route
    expect(html).not.toContain("blob.vercel-storage.com");
    expect(html).toContain("/api/storage/shots/");
    // ratio badge + monitor name + footer present; no scripts in server HTML
    expect(html).toContain("Shared Monitor");
    expect(html).toContain("https://shared.example.com");
    expect(html).toContain("Generated by ScreenshotTest.ai");
    expect(html).not.toMatch(/<script/);
  });

  it("unknown and revoked slugs → uniform notFound (no info leak)", async () => {
    const unknownSlug = "aaaaaaaaaaaaaaaaaaaaaa";
    expect(await getShareViewBySlug(db, unknownSlug)).toBeNull();
    await expect(
      ShareViewPage({ params: Promise.resolve({ slug: unknownSlug }) }),
    ).rejects.toThrow(/404/);

    // create then revoke → same uniform 404
    const created = await sharesPOST(requestAs(userA.id, "POST", { diffId: chainA.diffId }));
    const { slug } = (await created.json()) as { slug: string };
    await sharesDELETE(requestAs(userA.id, "DELETE", { slug }));
    await expect(
      ShareViewPage({ params: Promise.resolve({ slug }) }),
    ).rejects.toThrow(/404/);
  });

  it("malformed slug shape never reaches a DB query", async () => {
    expect(isValidShareSlug("../../etc/passwd")).toBe(false);
    await expect(
      ShareViewPage({ params: Promise.resolve({ slug: "../../etc/passwd" }) }),
    ).rejects.toThrow(/404/);
  });
});
