ALTER TABLE `vacations` ADD `swap_requested_at` integer;--> statement-breakpoint
ALTER TABLE `vacations` ADD `swap_requested_by` text REFERENCES user(id);--> statement-breakpoint
ALTER TABLE `vacations` ADD `swap_resolved_notified_at` integer;