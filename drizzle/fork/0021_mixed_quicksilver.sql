CREATE TABLE `user_names` (
	`user_id` text PRIMARY KEY NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text DEFAULT '' NOT NULL,
	`nickname` text,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
INSERT OR IGNORE INTO `user_names` (`user_id`, `first_name`, `last_name`, `nickname`)
SELECT `id`,
  CASE WHEN instr(`n`, ' ') = 0 THEN `n` ELSE substr(`n`, 1, instr(`n`, ' ') - 1) END,
  CASE WHEN instr(`n`, ' ') = 0 THEN '' ELSE trim(substr(`n`, instr(`n`, ' ') + 1)) END,
  NULL
FROM (SELECT `id`, trim(replace(replace(replace(`name`, char(9), ' '), char(10), ' '), char(13), ' ')) AS `n` FROM `user`);
--> statement-breakpoint
UPDATE `rotations` SET `entry_title` = replace(`entry_title`, '{Vorname}', '{Nickname}'), `day_off_title` = replace(`day_off_title`, '{Vorname}', '{Nickname}');
