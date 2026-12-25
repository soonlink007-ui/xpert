INSERT INTO interests (title, keywords, note, mode, enabled, last_found_count, total_found_count, created_at, updated_at)
SELECT w.value, w.value, '', 'all', 1, 0, 0, w.created_at, w.created_at
FROM watchlist w
WHERE w.kind = 'keyword'
  AND NOT EXISTS (
    SELECT 1 FROM interests i WHERE lower(i.title) = lower(w.value)
  );
--> statement-breakpoint
DELETE FROM watchlist WHERE kind = 'keyword';
--> statement-breakpoint
UPDATE interests SET scope_keywords = '[]' WHERE scope_keywords <> '[]';
