CREATE TABLE interests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  keywords TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'all',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_searched_at INTEGER,
  last_found_count INTEGER NOT NULL DEFAULT 0,
  total_found_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE interest_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  interest_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'report',
  handle TEXT,
  published_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX interest_hits_interest_idx ON interest_hits (interest_id, status);
