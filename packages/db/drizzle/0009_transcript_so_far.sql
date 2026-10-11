CREATE TABLE `transcript_so_far` (
	`job_id` text NOT NULL,
	`idx` integer NOT NULL,
	`run` integer NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer NOT NULL,
	`text` text NOT NULL,
	PRIMARY KEY(`job_id`, `idx`),
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Hand-written: the text so far lives exactly as long as the attempt that is writing it. Every
-- statement that changes who holds a job or what state it is in (claimed, finished, failed, handed
-- back, taken back after a lost lease) names one of these columns, and empties the job's rows in
-- the same transaction. Renewing the lease and reporting progress name neither, and leave them.
CREATE TRIGGER `transcript_so_far_ends` AFTER UPDATE OF `state`, `lease_owner`, `attempt` ON `jobs` BEGIN
  DELETE FROM `transcript_so_far` WHERE `job_id` = old.`id`;
END;
