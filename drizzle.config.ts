import { defineConfig } from "drizzle-kit";

// Migration source of truth (DATA_MODEL §5): drizzle-kit generates SQL into
// ./drizzle; scripts/migrate-local.mjs applies it to a local file DB for the
// parity test. Bootstrap DDL (src/db/bootstrap.ts) must mirror it exactly.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
