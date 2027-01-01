CREATE TABLE `blobs` (
	`key` text PRIMARY KEY NOT NULL,
	`content_type` text NOT NULL,
	`bytes` blob NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `diffs` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`baseline_run_id` text NOT NULL,
	`baseline_screenshot_key` text NOT NULL,
	`diff_pixel_ratio` real,
	`diff_image_key` text,
	`vision_status` text DEFAULT 'skipped' NOT NULL,
	`vision_provider` text,
	`vision_md` text,
	`region_report_json` text,
	`alerted_at` integer,
	`alert_channel` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `diffs_run_uq` ON `diffs` (`run_id`);--> statement-breakpoint
CREATE INDEX `diffs_alert_window_idx` ON `diffs` (`run_id`);--> statement-breakpoint
CREATE TABLE `monitors` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`viewport_w` integer NOT NULL,
	`viewport_h` integer NOT NULL,
	`schedule_cron` text NOT NULL,
	`threshold_pct` real NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`baseline_run_id` text,
	`last_run_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `monitors_user_idx` ON `monitors` (`user_id`);--> statement-breakpoint
CREATE INDEX `monitors_status_idx` ON `monitors` (`status`,`last_run_at`);--> statement-breakpoint
CREATE TABLE `rate_limit_hits` (
	`bucket_key` text NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`bucket_key`, `window_start`)
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`monitor_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`status` text NOT NULL,
	`screenshot_key` text,
	`http_status` integer,
	`error_message` text,
	`duration_ms` integer,
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `runs_monitor_started_idx` ON `runs` (`monitor_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `shares` (
	`id` text PRIMARY KEY NOT NULL,
	`diff_id` text NOT NULL,
	`slug` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`diff_id`) REFERENCES `diffs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shares_slug_uq` ON `shares` (`slug`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`is_operator` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `users_operator_idx` ON `users` (`is_operator`);