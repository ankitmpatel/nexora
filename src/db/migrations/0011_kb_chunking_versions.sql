CREATE TABLE `kb_document_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`name` text NOT NULL,
	`content` text NOT NULL,
	`metadata_json` text,
	`chunking_json` text,
	`chunk_count` integer DEFAULT 0 NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `kb_documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kb_document_versions_doc_version_unique` ON `kb_document_versions` (`document_id`,`version`);--> statement-breakpoint
ALTER TABLE `kb_chunks` ADD `version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `kb_chunks` ADD `chunk_index` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `kb_chunks` ADD `embed_text` text;--> statement-breakpoint
ALTER TABLE `kb_chunks` ADD `context` text;--> statement-breakpoint
CREATE INDEX `kb_chunks_doc_idx` ON `kb_chunks` (`document_id`);--> statement-breakpoint
ALTER TABLE `kb_documents` ADD `version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `kb_documents` ADD `metadata_json` text;--> statement-breakpoint
ALTER TABLE `kb_documents` ADD `chunking_json` text;--> statement-breakpoint
ALTER TABLE `kb_documents` ADD `updated_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `kb_documents_kb_name_idx` ON `kb_documents` (`kb_id`,`name`);--> statement-breakpoint
ALTER TABLE `knowledge_bases` ADD `chunking_json` text;--> statement-breakpoint
-- Existing documents were all split with the original recursive 1000/150 splitter.
UPDATE `kb_documents` SET `updated_at` = `created_at`, `metadata_json` = '{}', `chunking_json` = '{"strategy":"recursive","chunkSize":1000,"chunkOverlap":150}';--> statement-breakpoint
UPDATE `kb_chunks` SET `chunk_index` = (SELECT count(*) FROM `kb_chunks` c2 WHERE c2.`document_id` = `kb_chunks`.`document_id` AND c2.`rowid` < `kb_chunks`.`rowid`);--> statement-breakpoint
-- Keep each document's current content as its first version.
INSERT INTO `kb_document_versions` (`id`, `document_id`, `version`, `name`, `content`, `metadata_json`, `chunking_json`, `chunk_count`, `note`, `created_at`)
SELECT lower(hex(randomblob(10))), `id`, 1, `name`, `content`, `metadata_json`, `chunking_json`, `chunk_count`, 'Added before version history', `created_at`
FROM `kb_documents`;
