// Idempotent schema bootstrap (DATA_MODEL §5.2, portfolioforge pattern).
//
// Hand-written DDL that mirrors drizzle/0000_*.sql EXACTLY (columns, types,
// nullability, defaults) — enforced by tests/integration/schema-parity.test.ts
// and scripts/check-schema-drift.mjs (T04). Every statement is
// CREATE … IF NOT EXISTS, so running it on any DB state is safe.
//
// Single-flight: concurrent calls for the same client share one promise —
// exactly one DDL round per client instance.

interface SqlClient {
  execute(stmt: string): Promise<unknown>;
}

const BOOTSTRAP_STATEMENTS: readonly string[] = [
  `PRAGMA foreign_keys = ON`,
  `CREATE TABLE IF NOT EXISTS \`blobs\` (
\t\`key\` text PRIMARY KEY NOT NULL,
\t\`content_type\` text NOT NULL,
\t\`bytes\` blob NOT NULL,
\t\`size\` integer NOT NULL,
\t\`created_at\` integer NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS \`diffs\` (
\t\`id\` text PRIMARY KEY NOT NULL,
\t\`run_id\` text NOT NULL,
\t\`baseline_run_id\` text NOT NULL,
\t\`baseline_screenshot_key\` text NOT NULL,
\t\`diff_pixel_ratio\` real,
\t\`diff_image_key\` text,
\t\`vision_status\` text DEFAULT 'skipped' NOT NULL,
\t\`vision_provider\` text,
\t\`vision_md\` text,
\t\`region_report_json\` text,
\t\`alerted_at\` integer,
\t\`alert_channel\` text,
\t\`created_at\` integer NOT NULL,
\tFOREIGN KEY (\`run_id\`) REFERENCES \`runs\`(\`id\`) ON UPDATE no action ON DELETE cascade
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS \`diffs_run_uq\` ON \`diffs\` (\`run_id\`)`,
  `CREATE INDEX IF NOT EXISTS \`diffs_alert_window_idx\` ON \`diffs\` (\`run_id\`)`,
  `CREATE TABLE IF NOT EXISTS \`monitors\` (
\t\`id\` text PRIMARY KEY NOT NULL,
\t\`user_id\` text NOT NULL,
\t\`name\` text NOT NULL,
\t\`url\` text NOT NULL,
\t\`viewport_w\` integer NOT NULL,
\t\`viewport_h\` integer NOT NULL,
\t\`schedule_cron\` text NOT NULL,
\t\`threshold_pct\` real NOT NULL,
\t\`status\` text DEFAULT 'active' NOT NULL,
\t\`baseline_run_id\` text,
\t\`last_run_at\` integer,
\t\`created_at\` integer NOT NULL,
\t\`updated_at\` integer NOT NULL,
\tFOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade
)`,
  `CREATE INDEX IF NOT EXISTS \`monitors_user_idx\` ON \`monitors\` (\`user_id\`)`,
  `CREATE INDEX IF NOT EXISTS \`monitors_status_idx\` ON \`monitors\` (\`status\`,\`last_run_at\`)`,
  `CREATE TABLE IF NOT EXISTS \`rate_limit_hits\` (
\t\`bucket_key\` text NOT NULL,
\t\`window_start\` integer NOT NULL,
\t\`count\` integer DEFAULT 0 NOT NULL,
\tPRIMARY KEY(\`bucket_key\`, \`window_start\`)
)`,
  `CREATE TABLE IF NOT EXISTS \`runs\` (
\t\`id\` text PRIMARY KEY NOT NULL,
\t\`monitor_id\` text NOT NULL,
\t\`started_at\` integer NOT NULL,
\t\`finished_at\` integer,
\t\`status\` text NOT NULL,
\t\`screenshot_key\` text,
\t\`http_status\` integer,
\t\`error_message\` text,
\t\`duration_ms\` integer,
\tFOREIGN KEY (\`monitor_id\`) REFERENCES \`monitors\`(\`id\`) ON UPDATE no action ON DELETE cascade
)`,
  `CREATE INDEX IF NOT EXISTS \`runs_monitor_started_idx\` ON \`runs\` (\`monitor_id\`,\`started_at\`)`,
  `CREATE TABLE IF NOT EXISTS \`shares\` (
\t\`id\` text PRIMARY KEY NOT NULL,
\t\`diff_id\` text NOT NULL,
\t\`slug\` text NOT NULL,
\t\`created_at\` integer NOT NULL,
\tFOREIGN KEY (\`diff_id\`) REFERENCES \`diffs\`(\`id\`) ON UPDATE no action ON DELETE cascade
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS \`shares_slug_uq\` ON \`shares\` (\`slug\`)`,
  `CREATE TABLE IF NOT EXISTS \`users\` (
\t\`id\` text PRIMARY KEY NOT NULL,
\t\`label\` text NOT NULL,
\t\`is_operator\` integer DEFAULT false NOT NULL,
\t\`created_at\` integer NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS \`users_operator_idx\` ON \`users\` (\`is_operator\`)`,
];

async function runBootstrap(client: SqlClient): Promise<void> {
  for (const stmt of BOOTSTRAP_STATEMENTS) {
    await client.execute(stmt);
  }
}

const inflight = new WeakMap<object, Promise<void>>();

/**
 * Idempotent, single-flight bootstrap for the given client. Concurrent calls
 * with the same client instance share one DDL round; the PRAGMA and CREATE
 * statements are safe to run on any existing database.
 */
export function bootstrapSchema(client: SqlClient): Promise<void> {
  const existing = inflight.get(client);
  if (existing) {
    return existing;
  }
  const promise = runBootstrap(client).catch((err: unknown) => {
    inflight.delete(client); // allow retry on next call
    throw err;
  });
  inflight.set(client, promise);
  return promise;
}

/** Number of DDL statements executed by one bootstrap round (test/guard use). */
export const BOOTSTRAP_STATEMENT_COUNT = BOOTSTRAP_STATEMENTS.length;

export type { SqlClient as BootstrapSqlClient };
