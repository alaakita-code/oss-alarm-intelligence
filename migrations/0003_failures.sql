-- 背景處理失敗紀錄，供儀表板通知與人工覆核
CREATE TABLE IF NOT EXISTS failures (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_failures_open ON failures(resolved_at);
