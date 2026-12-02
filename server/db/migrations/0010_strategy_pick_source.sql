-- Where a strategy auto-pick came from: 'manual' (the Discover page's Paper trade
-- button or the New session dialog) or 'discovery' (the daily automatic hand-off),
-- and, for the latter, the Discovery run that ranked the symbol. Additive only.

ALTER TABLE strategy_picks ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE strategy_picks ADD COLUMN discovery_run_id TEXT;

CREATE INDEX idx_strategy_picks_symbol ON strategy_picks(symbol, created_at);
