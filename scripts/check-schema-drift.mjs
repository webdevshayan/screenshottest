// CI guard: schema drift (SEC-10 / DATA_MODEL §5.3). Every CREATE TABLE name
// in src/db/bootstrap.ts must exist in the drizzle migration set and
// vice-versa. Column-level parity is enforced by schema-parity.test.ts.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const BOOTSTRAP = join(ROOT, "src", "db", "bootstrap.ts");
const MIGRATIONS = join(ROOT, "drizzle");

function tableNamesFrom(sql) {
  const names = new Set();
  // tolerate quoting variants: `name` in migrations, \`name\` in the
  // template-literal DDL inside bootstrap.ts, and "name" forms.
  const re = /CREATE TABLE (?:IF NOT EXISTS )?[`"'\\]*(\w+)/g;
  let m;
  while ((m = re.exec(sql)) !== null) {
    names.add(m[1]);
  }
  return names;
}

const bootstrapSql = readFileSync(BOOTSTRAP, "utf8");
const bootstrapTables = tableNamesFrom(bootstrapSql);

const migrationTables = new Set();
for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
  for (const name of tableNamesFrom(readFileSync(join(MIGRATIONS, file), "utf8"))) {
    migrationTables.add(name);
  }
}

const missingInMigrations = [...bootstrapTables].filter((t) => !migrationTables.has(t));
const missingInBootstrap = [...migrationTables].filter((t) => !bootstrapTables.has(t));

if (missingInMigrations.length > 0 || missingInBootstrap.length > 0) {
  console.error("check-schema-drift: bootstrap DDL and drizzle migrations diverge");
  if (missingInMigrations.length > 0) {
    console.error(`  tables only in bootstrap.ts: ${missingInMigrations.join(", ")}`);
  }
  if (missingInBootstrap.length > 0) {
    console.error(`  tables only in drizzle/*.sql: ${missingInBootstrap.join(", ")}`);
  }
  console.error("  fix: change schema.ts → npm run db:generate → update bootstrap DDL → parity test");
  process.exit(1);
}
console.log(`check-schema-drift: clean (${bootstrapTables.size} tables in both bootstrap and migrations)`);
