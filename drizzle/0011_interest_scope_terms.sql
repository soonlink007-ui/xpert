ALTER TABLE interests ADD COLUMN scope_interest_titles text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE interests ADD COLUMN scope_keywords text DEFAULT '[]' NOT NULL;
