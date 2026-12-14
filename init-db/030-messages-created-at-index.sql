-- Arrivals ("messages synced in over the last N minutes") are read by
-- /api/throughput and /api/embedding-series on every dashboard poll. With no
-- index on created_at each read was a parallel seq scan of the whole table
-- (6.4M rows, 4.2 GB, ~7s, far longer under load), and abandoned polls piled
-- those scans up until ingestion could not get a connection. Partial on the
-- same text filter both queries use, so a window reads only its own rows.
CREATE INDEX IF NOT EXISTS idx_messages_created_at_text
ON messages (created_at)
WHERE content_text IS NOT NULL AND LENGTH(content_text) > 10;
