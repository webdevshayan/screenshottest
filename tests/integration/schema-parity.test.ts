import { afterAll, describe, expect, it } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootstrapSchema } from "@/db/bootstrap";
import { migrateLocal } from "../../scripts/migrate-local.mjs";
import { afterAllCleanup, getTestDb } from "../helpers/db";

// DATA_MODEL §5.3 parity: bootstrap DDL ≡ drizzle migration columns.
const TABLES = [
  "users",
  "monitors",
  "runs",
  "diffs",
  "shares",
  "blobs",
  "rate_limit_hits",
] as const;

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt: string | null;
}

function normalizeDefault(dflt: string | null): string | null {
  if (dflt === null) return null;
  const trimmed = dflt.trim().replace(/^'|'$/g, "").toLowerCase();
  if (trimmed === "false") return "0";
  if (trimmed === "true") return "1";
  return trimmed;
}

async function columnsOf(client: Client, table: string): Promise<ColumnInfo[]> {
  const res = await client.execute(`PRAGMA table_info('${table}')`);
  return res.rows
    .map((r) => ({
      name: String(r["name"]),
      type: String(r["type"]).toUpperCase(),
      notnull: Number(r["notnull"]),
      dflt: normalizeDefault(r["dflt_value"] === undefined || r["dflt_value"] === null ? null : String(r["dflt_value"])),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function tmpDb(): { client: Client; url: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "screenshottest-parity-"));
  const url = `file:${path.join(dir, "x.db")}`;
  return {
    client: createClient({ url }),
    url,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("schema parity — bootstrap DDL ≡ drizzle migration", () => {
  it("column sets (name, type, notnull, dflt) are identical for all 7 tables", async () => {
    const boot = tmpDb();
    const mig = tmpDb();
    try {
      await bootstrapSchema(boot.client);
      await migrateLocal(mig.url);

      for (const table of TABLES) {
        const bootCols = await columnsOf(boot.client, table);
        const migCols = await columnsOf(mig.client, table);
        expect(bootCols, table).toEqual(migCols);
        expect(bootCols.length, `${table} has columns`).toBeGreaterThan(0);
      }
    } finally {
      boot.cleanup();
      mig.cleanup();
    }
  });

  it("migration and bootstrap produce the same table name set", async () => {
    const boot = tmpDb();
    const mig = tmpDb();
    try {
      await bootstrapSchema(boot.client);
      await migrateLocal(mig.url);
      const names = async (client: Client): Promise<string[]> =>
        (
          await client.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
        ).rows.map((r) => String(r["name"]));
      expect(await names(boot.client)).toEqual(await names(mig.client));
    } finally {
      boot.cleanup();
      mig.cleanup();
    }
  });

  it("app-level DB (via getDb) is bootstrapped and usable", async () => {
    const { db } = await getTestDb();
    const { getOrCreateOperatorUser } = await import("@/db/queries");
    const op = await getOrCreateOperatorUser(db);
    expect(op.isOperator).toBe(true);
    const again = await getOrCreateOperatorUser(db);
    expect(again.id).toBe(op.id); // get-or-create returns the same row
  });

  afterAll(() => afterAllCleanup());
});
