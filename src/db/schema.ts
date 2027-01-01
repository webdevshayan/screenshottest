import { sqliteTable, text, integer, real, blob, primaryKey, uniqueIndex, index } from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),                       // UUID (crypto.randomUUID())
    label: text("label").notNull(),                    // "operator" for MVP; display name later
    isOperator: integer("is_operator", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [index("users_operator_idx").on(t.isOperator)],
);

export const monitors = sqliteTable(
  "monitors",
  {
    id: text("id").primaryKey(),                       // UUID
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),                      // default = hostname, ≤80 chars (zod)
    url: text("url").notNull(),                        // https (or http) URL, SSRF-validated at create/update
    viewportW: integer("viewport_w").notNull(),        // 320–3840 (zod)
    viewportH: integer("viewport_h").notNull(),        // 320–3840 (zod)
    scheduleCron: text("schedule_cron").notNull(),     // restricted 5-field grammar (ARCH §4.3)
    thresholdPct: real("threshold_pct").notNull(),     // 0.1–100; alert when diffPixelRatio > this
    status: text("status", { enum: ["active", "paused"] }).notNull().default("active"),
    baselineRunId: text("baseline_run_id"),            // pinned baseline; null = auto (last ok run). App-enforced (D12)
    lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [
    index("monitors_user_idx").on(t.userId),                    // dashboard list (the only list query)
    index("monitors_status_idx").on(t.status, t.lastRunAt),     // cron due-set scan: active monitors, oldest-first
  ],
);

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),                       // UUID — also the storage key component
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    status: text("status", { enum: ["ok", "failed", "timeout"] }).notNull(),
    screenshotKey: text("screenshot_key"),             // storage key; null when capture failed early
    httpStatus: integer("http_status"),
    errorMessage: text("error_message"),               // ≤300 chars, rule-describing, never echoes input
    durationMs: integer("duration_ms"),
  },
  (t) => [
    index("runs_monitor_started_idx").on(t.monitorId, t.startedAt), // history list + "last ok run" baseline lookup
  ],
);

export const diffs = sqliteTable(
  "diffs",
  {
    id: text("id").primaryKey(),                       // UUID — also the diff-image key component
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    baselineRunId: text("baseline_run_id").notNull(),  // app-enforced pointer (D12)
    baselineScreenshotKey: text("baseline_screenshot_key").notNull(),
    diffPixelRatio: real("diff_pixel_ratio"),          // 0–100; null = baseline run (no comparison) or undecodable
    diffImageKey: text("diff_image_key"),              // overlay PNG key; null when ratio is null
    visionStatus: text("vision_status", { enum: ["ok", "pixel_only", "error", "skipped"] })
      .notNull()
      .default("skipped"),
    visionProvider: text("vision_provider"),           // "openai" | "openrouter" | "gemini" | "pixel-only" | null
    visionMd: text("vision_md"),                       // PLAIN TEXT (≤4000 chars) — rendered as text nodes only (I7)
    regionReportJson: text("region_report_json", { mode: "json" }), // Region[] (ARCH §7.5) — deterministic fallback
    alertedAt: integer("alerted_at", { mode: "timestamp_ms" }),
    alertChannel: text("alert_channel"),               // "email" | "webhook" | null (failed attempt → null)
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [
    uniqueIndex("diffs_run_uq").on(t.runId),                    // exactly one diff per run
    index("diffs_alert_window_idx").on(t.runId),                // 6 h dedup query joins runs→monitors
  ],
);

export const shares = sqliteTable(
  "shares",
  {
    id: text("id").primaryKey(),                       // UUID
    diffId: text("diff_id")
      .notNull()
      .references(() => diffs.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),                      // 22-char base64url of 128 random bits — the ONLY handle
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("shares_slug_uq").on(t.slug)],
);

// Storage-variant table: bytes live in Turso/libsql when BLOB_READ_WRITE_TOKEN is absent.
export const blobs = sqliteTable("blobs", {
  key: text("key").primaryKey(),                       // "shots/{monitorId}/{runId}.png" | "diffs/{diffId}.png"
  contentType: text("content_type").notNull(),         // "image/png"
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
  size: integer("size").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const rateLimitHits = sqliteTable(
  "rate_limit_hits",
  {
    bucketKey: text("bucket_key").notNull(),           // "login:ip:…", "monitors:ip:…", "run:monitor:…" (no raw secrets)
    windowStart: integer("window_start").notNull(),    // unix seconds of fixed-window start
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucketKey, t.windowStart] })], // composite PK = the atomic upsert key
);
