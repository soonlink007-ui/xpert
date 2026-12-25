ALTER TABLE saved_items ADD COLUMN confirm_status TEXT NOT NULL DEFAULT 'confirmed';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN confirm_status TEXT NOT NULL DEFAULT 'pending';
--> statement-breakpoint
UPDATE saved_items SET confirm_status = CASE WHEN user_confirmed = 1 THEN 'confirmed' ELSE 'pending' END;
--> statement-breakpoint
UPDATE interest_hits SET confirm_status = CASE WHEN status = 'saved' THEN 'confirmed' WHEN status = 'dismissed' THEN 'to_delete' ELSE 'pending' END;
