CREATE TABLE `approval_links` (
	`id` text PRIMARY KEY NOT NULL,
	`approval_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `approval_links_token_hash_unique` ON `approval_links` (`token_hash`);--> statement-breakpoint
CREATE INDEX `approval_links_approval_idx` ON `approval_links` (`approval_id`);--> statement-breakpoint
CREATE TABLE `email_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`host` text NOT NULL,
	`port` integer DEFAULT 993 NOT NULL,
	`secure` integer DEFAULT true NOT NULL,
	`user` text NOT NULL,
	`password` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_accounts_name_unique` ON `email_accounts` (`name`);--> statement-breakpoint
ALTER TABLE `approvals` ADD `kind` text DEFAULT 'approval' NOT NULL;--> statement-breakpoint
ALTER TABLE `approvals` ADD `answer` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `wake_at` integer;--> statement-breakpoint
-- The single IMAP account from Settings (imap_* keys) becomes the first email account.
INSERT INTO `email_accounts` (`id`, `name`, `host`, `port`, `secure`, `user`, `password`, `created_at`, `updated_at`)
SELECT 'imap-default', 'Default', h.`value`, COALESCE(CAST(p.`value` AS integer), 993), CASE WHEN s.`value` = 'false' THEN 0 ELSE 1 END, u.`value`, pw.`value`, CAST(strftime('%s', 'now') AS integer) * 1000, CAST(strftime('%s', 'now') AS integer) * 1000
FROM `settings` h
JOIN `settings` u ON u.`key` = 'imap_user'
JOIN `settings` pw ON pw.`key` = 'imap_password'
LEFT JOIN `settings` p ON p.`key` = 'imap_port'
LEFT JOIN `settings` s ON s.`key` = 'imap_secure'
WHERE h.`key` = 'imap_host';--> statement-breakpoint
DELETE FROM `settings` WHERE `key` IN ('imap_host', 'imap_port', 'imap_secure', 'imap_user', 'imap_password');
