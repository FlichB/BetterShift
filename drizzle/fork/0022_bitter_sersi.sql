CREATE TABLE `rotation_auto_extend` (
	`rotation_id` text PRIMARY KEY NOT NULL,
	`checked_on` text,
	`extended_on` text,
	`extended_to` text,
	`error` text,
	`warnings` text DEFAULT '[]' NOT NULL,
	`banned_members` text DEFAULT '[]' NOT NULL,
	`holiday_gap_years` text DEFAULT '[]' NOT NULL,
	`holiday_mailed_years` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`rotation_id`) REFERENCES `rotations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `rotation_auto_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`rotation_id` text NOT NULL,
	`error_code` text,
	`year` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`last_error` text,
	`created_at` integer DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`rotation_id`) REFERENCES `rotations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `rotation_auto_outbox_due_idx` ON `rotation_auto_outbox` (`status`,`next_attempt_at`);--> statement-breakpoint
ALTER TABLE `rotations` ADD `auto_extend_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `rotations` ADD `auto_extend_months` integer DEFAULT 6 NOT NULL;