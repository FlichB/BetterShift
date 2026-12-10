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
FROM (SELECT `id`, trim(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(`name`, char(9), ' '), char(10), ' '), char(11), ' '), char(12), ' '), char(13), ' '), char(160), ' '), char(5760), ' '), char(8192), ' '), char(8193), ' '), char(8194), ' '), char(8195), ' '), char(8196), ' '), char(8197), ' '), char(8198), ' '), char(8199), ' '), char(8200), ' '), char(8201), ' '), char(8202), ' '), char(8232), ' '), char(8233), ' '), char(8239), ' '), char(8287), ' '), char(12288), ' '), char(65279), ' ')) AS `n` FROM `user`);
--> statement-breakpoint
UPDATE `rotations` SET `entry_title` = replace(`entry_title`, '{Vorname}', '{Nickname}'), `day_off_title` = replace(`day_off_title`, '{Vorname}', '{Nickname}');
