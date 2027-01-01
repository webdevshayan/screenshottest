// Applies drizzle migration SQL files (drizzle/*.sql) to a local libsql DB.
// Used by tests/integration/schema-parity.test.ts (via import) and locally
// via `npm run db:migrate:local`. NOT used in production — prod applies
// migrations with drizzle-kit at deploy (DATA_MODEL §5).
import { createClient } from "@libsql/client";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../drizzle");

/**
 * Apply every migration file (sorted by filename) to the DB at `dbUrl`
 * (e.g. file:/tmp/x.db). Intended for FRESH databases — the drizzle SQL is
 * not IF-NOT-EXISTS flavored.
 */
export async function migrateLocal(dbUrl) {
  const client = createClient({ url: dbUrl });
  try {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      const statements = sql
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await client.execute(stmt);
      }
    }
  } finally {
    client.close();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  const target = process.argv[2] ?? process.env.LOCAL_DB_PATH;
  if (!target) {
    console.error("usage: node scripts/migrate-local.mjs <file:db-url>");
    process.exit(1);
  }
  migrateLocal(target)
    .then(() => {
      console.log(`migrations applied to ${target}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
