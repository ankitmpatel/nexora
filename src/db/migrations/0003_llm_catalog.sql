CREATE TABLE `llm_models` (
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`source` text NOT NULL,
	`available` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`provider`, `model`)
);
--> statement-breakpoint
CREATE TABLE `llm_providers` (
	`id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_error` text,
	`checked_at` integer
);
