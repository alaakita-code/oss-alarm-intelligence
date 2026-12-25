-- 列表排序、時間範圍與統計查詢用索引（降低 D1 讀取列數）
CREATE INDEX IF NOT EXISTS idx_incidents_created ON incidents(created_at);
CREATE INDEX IF NOT EXISTS idx_incidents_status_created ON incidents(status, created_at);
CREATE INDEX IF NOT EXISTS idx_alarms_ts ON alarms(ts);
