ALTER TABLE saved_items ADD COLUMN inserted_at INTEGER;
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN inserted_by TEXT NOT NULL DEFAULT 'unknown';
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN insert_source TEXT NOT NULL DEFAULT 'legacy';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN inserted_at INTEGER;
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN inserted_by TEXT NOT NULL DEFAULT 'unknown';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN insert_source TEXT NOT NULL DEFAULT 'legacy';
--> statement-breakpoint
UPDATE saved_items SET inserted_at = created_at;
--> statement-breakpoint
UPDATE saved_items SET inserted_by = 'muse', insert_source = 'muse_offline'
WHERE origin_query LIKE '兴趣点%' OR origin_query = '离线搜集';
--> statement-breakpoint
UPDATE saved_items SET inserted_by = 'user', insert_source = 'user_manual'
WHERE inserted_by = 'unknown' AND (kind = 'manual' OR origin_query = '');
--> statement-breakpoint
UPDATE saved_items SET inserted_by = 'user', insert_source = 'user_search'
WHERE inserted_by = 'unknown';
--> statement-breakpoint
UPDATE interest_hits SET inserted_at = created_at, inserted_by = 'muse', insert_source = 'muse_offline';
