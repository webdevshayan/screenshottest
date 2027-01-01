import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootstrapSchema } from "@/db/bootstrap";
import { newId } from "@/db/uuid";
import {
  insertDiff,
  insertMonitor,
  insertRun,
  type InsertMonitorValues,
} from "@/db/queries";
import {
  afterAllCleanup,
  getTestDb,
  seedMonitorChain,
  seedUsers,
} from "../helpers/db";

const EXPECTED_TABLES = [
  "users",
  "monitors",
  "runs",
  "diffs",
  "shares",
  "blobs",
  "rate_limit_hits",
];

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function monitorValues(): InsertMonitorValues {
  return {
    name: "Id Audit Target",
    url: "https://id-audit.test/",
    viewportW: 1280,
    viewportH: 720,
    scheduleCron: "0 3 * * *",
    thresholdPct: 2,
  };
}

function tmpFileDb(): { client: Client; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "screenshottest-dbtest-"));
  const client = createClient({ url: `file:${path.join(dir, "x.db")}` });
  return { client, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function tableNames(client: Client): Promise<string[]> {
  const res = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return res.rows.map((r) => String(r["name"]));
}

describe("db — bootstrap", () => {
  it("creates all 7 tables idempotently on a fresh file DB", async () => {
    const { client, cleanup } = tmpFileDb();
    try {
      await bootstrapSchema(client);
      await bootstrapSchema(client); // second run: no error, no duplicates
      const names = await tableNames(client);
      expect(names.sort()).toEqual([...EXPECTED_TABLES].sort());
    } finally {
      cleanup();
    }
  });

  it("concurrent init performs exactly ONE DDL round (single-flight)", async () => {
    const { client, cleanup } = tmpFileDb();
    try {
      let createTableCount = 0;
      const counting = {
        execute(stmt: string): Promise<unknown> {
          if (stmt.includes("CREATE TABLE")) createTableCount += 1;
          return client.execute(stmt);
        },
      };
      await Promise.all([
        bootstrapSchema(counting),
        bootstrapSchema(counting),
        bootstrapSchema(counting),
      ]);
      // 7 tables + 1 PRAGMA round shared across all three callers
      expect(createTableCount).toBe(7);
      // a later call for the same client is fully memoized
      await bootstrapSchema(counting);
      expect(createTableCount).toBe(7);
    } finally {
      cleanup();
    }
  });
});

describe("db — insert helper id preservation (spread-order regression)", () => {
  // Shares the file's single tmp DB (created on first getTestDb(); the FK
  // cascade describe's afterAllCleanup is the file's one teardown — after
  // that the memoized getDb() client points at a deleted file, so this
  // describe must run BEFORE any cleanup).

  it("insertRun without id returns a valid generated id (omitted and explicitly undefined)", async () => {
    const { db } = await getTestDb();
    const { userA } = await seedUsers(db);
    const monitor = await insertMonitor(db, userA.id, monitorValues());

    const omitted = await insertRun(db, { monitorId: monitor.id, status: "ok" });
    expect(omitted.id).toMatch(UUID_V4);

    // The old `{ id: ..., ...values }` spread let this own `id: undefined`
    // property clobber the computed key (values(): NOT NULL PK failure).
    const explicitUndefined = await insertRun(db, {
      id: undefined,
      monitorId: monitor.id,
      status: "ok",
    });
    expect(explicitUndefined.id).toMatch(UUID_V4);
    expect(explicitUndefined.id).not.toBe(omitted.id);
  });

  it("insertRun with an explicit id preserves it exactly", async () => {
    const { db } = await getTestDb();
    const { userA } = await seedUsers(db);
    const monitor = await insertMonitor(db, userA.id, monitorValues());
    const runId = newId();
    const run = await insertRun(db, {
      id: runId,
      monitorId: monitor.id,
      status: "ok",
    });
    expect(run.id).toBe(runId); // storage key component — must survive verbatim
  });

  it("insertDiff generates a valid id without one and preserves an explicit id", async () => {
    const { db } = await getTestDb();
    const { userA } = await seedUsers(db);
    const monitor = await insertMonitor(db, userA.id, monitorValues());
    // diffs_run_uq: at most one diff per run — two runs, one diff each.
    const runA = newId();
    const runB = newId();
    await insertRun(db, { id: runA, monitorId: monitor.id, status: "ok" });
    await insertRun(db, { id: runB, monitorId: monitor.id, status: "ok" });

    const generated = await insertDiff(db, {
      runId: runA,
      baselineRunId: runA,
      baselineScreenshotKey: `shots/${monitor.id}/${runA}.png`,
      diffPixelRatio: 0,
      diffImageKey: null,
    });
    expect(generated.id).toMatch(UUID_V4);

    const diffId = newId();
    const explicit = await insertDiff(db, {
      id: diffId,
      runId: runB,
      baselineRunId: runB,
      baselineScreenshotKey: `shots/${monitor.id}/${runB}.png`,
      diffPixelRatio: null,
      diffImageKey: null,
    });
    expect(explicit.id).toBe(diffId); // diff-image key component
  });

  it("insertMonitor generates its own id (values carry no id — audit pin)", async () => {
    const { db } = await getTestDb();
    const { userA } = await seedUsers(db);
    const monitor = await insertMonitor(db, userA.id, monitorValues());
    expect(monitor.id).toMatch(UUID_V4);
    expect(monitor.userId).toBe(userA.id);
  });
});

describe("db — FK cascade monitor → runs → diffs → shares", () => {
  let client: Client;
  beforeAll(async () => {
    client = (await getTestDb()).client;
  });
  afterAll(() => afterAllCleanup());

  it("deleting a user cascades the whole chain and leaves standalone tables alone", async () => {
    const { db } = await getTestDb();
    const { userA, userB } = await seedUsers(db);
    await seedMonitorChain(db, userA.id);
    await seedMonitorChain(db, userB.id);

    // standalone tables are unaffected by the cascade
    await client.execute(
      "INSERT INTO rate_limit_hits (bucket_key, window_start, count) VALUES ('k', 1, 1)",
    );
    await client.execute(
      "INSERT INTO blobs (key, content_type, bytes, size, created_at) VALUES ('shots/x/y.png', 'image/png', x'00', 1, 1700000000000)",
    );

    const { users: usersTable } = await import("@/db/schema");
    await db.delete(usersTable);

    const remaining = await tableNames(client);
    expect(remaining.sort()).toEqual([...EXPECTED_TABLES].sort());

    for (const table of ["monitors", "runs", "diffs", "shares", "users"] as const) {
      const res = await client.execute(`SELECT COUNT(*) AS c FROM ${table}`);
      expect(Number(res.rows[0]?.["c"]), table).toBe(0);
    }

    const rl = await client.execute("SELECT COUNT(*) AS c FROM rate_limit_hits");
    expect(Number(rl.rows[0]?.["c"])).toBe(1);
    const blobCount = await client.execute("SELECT COUNT(*) AS c FROM blobs");
    expect(Number(blobCount.rows[0]?.["c"])).toBe(1);
    void newId; // keep uuid import used by seed helpers' shared module graph
  });
});


describe("db — getDb() memoization + config guard", () => {
  it("concurrent getDb() calls share one client and one bootstrap", async () => {
    const { client: c1 } = await getTestDb();
    const { getDb, getDbClient } = await import("@/db/index");
    const [dbA, dbB] = await Promise.all([getDb(), getDb()]);
    const clientA = await getDbClient();
    const clientB = await getDbClient();
    expect(clientA).toBe(clientB);
    expect(dbA).toBe(dbB);
    expect(clientA).toBe(c1); // same underlying client as the helper's
  });

  it("rejects a LOCAL_DB_PATH without the file: scheme", async () => {
    await getTestDb();
    const saved = process.env.LOCAL_DB_PATH;
    process.env.LOCAL_DB_PATH = "/tmp/not-a-libsql-url";
    vi.resetModules();
    try {
      const fresh = await import("@/db/index");
      await expect(fresh.getDb()).rejects.toThrow(/file: scheme/);
    } finally {
      process.env.LOCAL_DB_PATH = saved;
      vi.resetModules();
    }
  });
});

describe("healthz contract", () => {
  it("returns ok + dbMode + storageMode without touching tables", async () => {
    await getTestDb();
    const { GET } = await import("@/app/api/healthz/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      dbMode: string;
      storageMode: string;
    };
    // no BLOB_READ_WRITE_TOKEN in the test env → libsql storage driver
    expect(body).toEqual({ ok: true, dbMode: "local", storageMode: "libsql" });
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("storageMode flips to blob only while BLOB_READ_WRITE_TOKEN is set (DEV-6)", async () => {
    await getTestDb();
    const { GET } = await import("@/app/api/healthz/route");
    const saved = process.env.BLOB_READ_WRITE_TOKEN;
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test-fake-token";
    try {
      const res = await GET();
      const body = (await res.json()) as { storageMode: string };
      expect(body.storageMode).toBe("blob");
    } finally {
      if (saved === undefined) {
        delete process.env.BLOB_READ_WRITE_TOKEN;
      } else {
        process.env.BLOB_READ_WRITE_TOKEN = saved;
      }
    }
  });
});
