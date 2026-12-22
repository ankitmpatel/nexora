CREATE TABLE `workflow_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_id` text NOT NULL,
	`version` integer NOT NULL,
	`graph_json` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`published_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workflow_id`) REFERENCES `workflows`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_versions_wf_version_unique` ON `workflow_versions` (`workflow_id`,`version`);--> statement-breakpoint
ALTER TABLE `runs` ADD `is_draft` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `workflows` ADD `draft_graph_json` text;--> statement-breakpoint
ALTER TABLE `workflows` ADD `draft_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workflows` ADD `draft_updated_by` text;--> statement-breakpoint
-- Keep each workflow's current graph as its first stored version. Older version numbers were bumped by
-- every autosave and had no graph kept, so runs that name them show the version as not kept.
INSERT INTO `workflow_versions` (`id`, `workflow_id`, `version`, `graph_json`, `note`, `published_by`, `created_at`)
SELECT lower(hex(randomblob(10))), `id`, `version`, `graph_json`, 'Saved before version history', NULL, `updated_at`
FROM `workflows`;
