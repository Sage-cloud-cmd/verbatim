ALTER TABLE `jobs` ADD `priority` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `transcripts` ADD `gaps` text;--> statement-breakpoint
ALTER TABLE `transcripts` ADD `speakers_missing` text;