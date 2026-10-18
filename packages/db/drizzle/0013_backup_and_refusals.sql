ALTER TABLE `provider_settings` ADD `refused_detail` text;--> statement-breakpoint
ALTER TABLE `provider_settings` ADD `refused_at` integer;--> statement-breakpoint
ALTER TABLE `transcripts` ADD `backup_because` text;