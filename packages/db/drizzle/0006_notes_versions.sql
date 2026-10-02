CREATE TABLE `notes_versions` (
	`id` integer PRIMARY KEY NOT NULL,
	`video_id` text NOT NULL,
	`revision` integer NOT NULL,
	`markdown` text NOT NULL,
	`edited` integer NOT NULL,
	`model` text,
	`written_at` integer NOT NULL,
	`replaced_at` integer NOT NULL,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notes_versions_video_revision` ON `notes_versions` (`video_id`,`revision`);