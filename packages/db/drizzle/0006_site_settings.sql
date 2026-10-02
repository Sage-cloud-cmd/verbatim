CREATE TABLE `site_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`media_retention_days` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT "site_settings_one_row" CHECK("site_settings"."id" = 1)
);
