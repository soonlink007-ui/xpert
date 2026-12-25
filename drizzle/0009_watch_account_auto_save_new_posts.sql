ALTER TABLE watchlist ADD COLUMN auto_save_new_posts INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE watchlist ADD COLUMN last_auto_checked_at INTEGER;
--> statement-breakpoint
ALTER TABLE watchlist ADD COLUMN auto_saved_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE auto_saved_seen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url_key TEXT NOT NULL UNIQUE,
  handle TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
