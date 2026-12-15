ALTER TABLE `rotation_members` ADD `experienced` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `rotations` ADD `require_experienced` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `notification_preferences` ADD `no_experienced` integer DEFAULT true NOT NULL;