ALTER TABLE interests ADD COLUMN refine_limit integer DEFAULT 50 NOT NULL;
--> statement-breakpoint
ALTER TABLE interests ADD COLUMN time_range text DEFAULT 'last_1d' NOT NULL;
--> statement-breakpoint
ALTER TABLE interests ADD COLUMN time_start text;
--> statement-breakpoint
ALTER TABLE interests ADD COLUMN account_scope text DEFAULT 'all' NOT NULL;
--> statement-breakpoint
ALTER TABLE interests ADD COLUMN account_handles text DEFAULT '[]' NOT NULL;
