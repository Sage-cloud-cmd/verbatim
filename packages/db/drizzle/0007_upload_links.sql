CREATE TABLE `upload_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`title` text,
	`upload_id` text,
	`used_at` integer,
	`video_id` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_links_code` ON `upload_links` (`code_hash`);--> statement-breakpoint
CREATE INDEX `upload_links_owner` ON `upload_links` (`user_id`,`expires_at`);