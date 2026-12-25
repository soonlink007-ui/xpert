ALTER TABLE saved_items ADD COLUMN image_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN video_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN video_poster_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN fit_score INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN freshness_score INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE saved_items ADD COLUMN heat_score INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN image_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN video_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN video_poster_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN fit_score INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN freshness_score INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE interest_hits ADD COLUMN heat_score INTEGER NOT NULL DEFAULT 0;
