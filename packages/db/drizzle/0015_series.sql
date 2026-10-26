CREATE TABLE `series` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`platform` text NOT NULL,
	`source_key` text NOT NULL,
	`source_url` text,
	`title` text NOT NULL,
	`parts_total` integer,
	`overview_markdown` text,
	`overview_model` text,
	`overview_at` integer,
	`overview_sources` text,
	`overview_wanted_at` integer,
	`overview_state` text DEFAULT 'idle' NOT NULL,
	`overview_error_code` text,
	`overview_error_detail` text,
	`overview_lease_owner` text,
	`overview_lease_expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `series_owner_source` ON `series` (`user_id`,`source_key`);--> statement-breakpoint
CREATE INDEX `series_overview_wanted` ON `series` (`overview_state`,`overview_wanted_at`);--> statement-breakpoint
ALTER TABLE `videos` ADD `series_id` text REFERENCES series(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `videos` ADD `series_index` integer;--> statement-breakpoint
CREATE INDEX `videos_series` ON `videos` (`series_id`,`series_index`);