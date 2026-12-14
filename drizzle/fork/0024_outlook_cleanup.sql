CREATE TABLE `outlook_cleanup_events` (
	`event_id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`subject` text NOT NULL,
	`starts_at` integer NOT NULL,
	`attendee_count` integer NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`last_error` text,
	`done_at` integer
);
--> statement-breakpoint
CREATE INDEX `outlook_cleanup_events_runId_idx` ON `outlook_cleanup_events` (`run_id`);--> statement-breakpoint
CREATE INDEX `outlook_cleanup_events_state_idx` ON `outlook_cleanup_events` (`state`,`starts_at`);--> statement-breakpoint
CREATE TABLE `outlook_cleanup_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`started_by` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`total` integer NOT NULL
);
