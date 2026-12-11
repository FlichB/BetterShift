ALTER TABLE `rotations` ADD `outlook_horizon_months` integer DEFAULT 3;--> statement-breakpoint
ALTER TABLE `rotations` ADD `outlook_horizon_cadence` text DEFAULT 'daily' NOT NULL;