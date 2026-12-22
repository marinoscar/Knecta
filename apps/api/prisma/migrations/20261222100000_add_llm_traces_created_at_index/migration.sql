-- DIAG.5 (#519): the daily retention job selects Data Agent traces older than
-- the cutoff in batches; without this index each batch scans the whole table.
CREATE INDEX IF NOT EXISTS "llm_traces_created_at_idx" ON "llm_traces"("created_at");
