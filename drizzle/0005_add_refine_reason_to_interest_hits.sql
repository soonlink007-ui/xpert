ALTER TABLE interest_hits ADD COLUMN refine_reason TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN relevance INTEGER NOT NULL DEFAULT 0;
