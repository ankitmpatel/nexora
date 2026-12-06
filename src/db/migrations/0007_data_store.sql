CREATE TABLE `kv_store` (
	`scope` text NOT NULL,
	`key` text NOT NULL,
	`value_json` text,
	`updated_at` integer NOT NULL,
	`expires_at` integer,
	PRIMARY KEY(`scope`, `key`)
);
--> statement-breakpoint
CREATE INDEX `kv_store_expires_idx` ON `kv_store` (`expires_at`);