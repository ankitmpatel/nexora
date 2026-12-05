CREATE TABLE `run_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`at` integer NOT NULL,
	`type` text NOT NULL,
	`step_id` text,
	`node_id` text,
	`data_json` text NOT NULL,
	`prev_hash` text NOT NULL,
	`hash` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `run_audit_run_idx` ON `run_audit` (`run_id`,`seq`);--> statement-breakpoint
CREATE TABLE `run_spans` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`step_id` text NOT NULL,
	`parent_span_id` text,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`provider` text,
	`model` text,
	`input_json` text,
	`output_json` text,
	`error` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_read_tokens` integer,
	`cache_write_tokens` integer,
	`reasoning_tokens` integer,
	`cost_usd` real,
	`child_run_id` text,
	`started_at` integer NOT NULL,
	`first_token_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `run_spans_run_idx` ON `run_spans` (`run_id`,`started_at`);--> statement-breakpoint
ALTER TABLE `llm_models` ADD `input_price` real;--> statement-breakpoint
ALTER TABLE `llm_models` ADD `output_price` real;--> statement-breakpoint
ALTER TABLE `llm_models` ADD `cache_read_price` real;--> statement-breakpoint
ALTER TABLE `llm_models` ADD `cache_write_price` real;--> statement-breakpoint
ALTER TABLE `run_steps` ADD `cache_read_tokens` integer;--> statement-breakpoint
ALTER TABLE `run_steps` ADD `cache_write_tokens` integer;--> statement-breakpoint
ALTER TABLE `run_steps` ADD `llm_calls` integer;--> statement-breakpoint
ALTER TABLE `run_steps` ADD `cost_usd` real;--> statement-breakpoint
ALTER TABLE `run_steps` ADD `cost_incomplete` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `run_steps` ADD `models_json` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `parent_run_id` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `parent_step_id` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `input_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `output_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `cache_read_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `cache_write_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `llm_calls` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `cost_usd` real;--> statement-breakpoint
ALTER TABLE `runs` ADD `cost_incomplete` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `traced` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `audited` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `audit_hash` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `actor_json` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `workflow_version` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `graph_snapshot_json` text;--> statement-breakpoint
CREATE INDEX `runs_parent_idx` ON `runs` (`parent_run_id`);--> statement-breakpoint
ALTER TABLE `workflows` ADD `trace_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `workflows` ADD `audit_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `runs` SET
	`input_tokens` = (SELECT coalesce(sum(`input_tokens`), 0) FROM `run_steps` WHERE `run_steps`.`run_id` = `runs`.`id`),
	`output_tokens` = (SELECT coalesce(sum(`output_tokens`), 0) FROM `run_steps` WHERE `run_steps`.`run_id` = `runs`.`id`);
