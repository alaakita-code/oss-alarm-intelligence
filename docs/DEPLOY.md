# 升級與營運說明（Cloudflare 網頁介面）

適用於從兩個 Worker 的舊版升級至 v1.2 以上。首次部署見 [README](../README.md#首次部署至-cloudflare)。

資料表若由 D1 Console 手動建立，請勿再對同一資料庫執行 `npm run db:migrate:remote`：Wrangler 沒有手動執行的紀錄，會從第一個檔案重新套用，並在新增既有欄位時失敗。

v1.2 起只有一個 Worker：`oss-alarm-intelligence` 同時處理網頁、API 與 Queue。原 `oss-alarm-consumer` 於切換完成後刪除。

順序固定：先確認零費用條件，再備妥資料表與 Token，再切換 Queue 消費者，最後合併程式。

## 步驟 0：確認零費用條件

Cloudflare Dashboard → 帳戶首頁 → 帳單（Billing）→ 訂閱（Subscriptions）。Workers 方案必須是 Free，不可是 Workers Paid。

| 服務 | Free 方案額度 | 超過時 | 依據 |
|---|---|---|---|
| Workers 請求 | 100,000 次／日 | 請求失敗，不收費 | Cloudflare Workers 計價與限制文件 |
| D1 | 儲存 5 GB、每日讀 500 萬列、寫 10 萬列 | 操作失敗，不收費 | Cloudflare 方案頁 |
| Queues | 10,000 次操作／日（每則訊息計 3 次：寫、讀、刪）、訊息保留 24 小時 | 操作失敗，不收費 | Queues 計價文件 |
| Workers AI | 10,000 Neurons／日 | 呼叫失敗，程式自動改用規則建議 | Workers AI 計價文件 |

只有升級到 Workers Paid（每月最低 5 美元）才可能計費。本專案不使用 R2、Zero Trust 或任何需綁定付款方式的服務。
想完全不呼叫 AI：新增密鑰 `AI_DISABLED`，值為 `1`。

| 步 | 位置 | 動作 | 原因 |
|---|---|---|---|
| 1 | D1 → oss-alarm-db → Console | 貼上下方三段 SQL（索引、事件歷程表、失敗表），一次一句執行 | 失敗通知需要失敗表；索引降低每日讀取列數 |
| 2 | Worker `oss-alarm-intelligence` → 設定 → 變數和密鑰（執行時） | 新增密鑰 `INGEST_TOKEN`（Secret） | 未設定時寫入一律停用 |
| 3 | Queues → oss-alarm-ingest-queue → 設定 | 移除目前的消費者（oss-alarm-consumer） | 一個 Queue 只能有一個消費者；不移除，步驟 4 的部署會失敗 |
| 4 | GitHub | 合併 v1.2 變更；主 Worker 的 Git 連動自動執行 `npx wrangler deploy` | `wrangler.toml` 已宣告消費者與 AI 繫結 |
| 5 | 網站 `/api/health` | 確認 `ok:true` 且 `checks.queue` 為 true | 驗證部署 |
| 6 | Workers → oss-alarm-consumer | 確認步驟 5 正常後刪除該 Worker | 避免殘留舊程式 |
| 7 | 網站 → 系統頁 | 填入同一組 Token | v1.2.1 起讀取也需要 Token；未填時列表會顯示未授權 |

步驟 3 到 4 之間新進的訊息會留在 Queue（保留期內不遺失），部署後由新消費者處理。

```sql
-- 索引（migrations/0004_indexes.sql）
CREATE INDEX IF NOT EXISTS idx_incidents_created ON incidents(created_at);
CREATE INDEX IF NOT EXISTS idx_incidents_status_created ON incidents(status, created_at);
CREATE INDEX IF NOT EXISTS idx_alarms_ts ON alarms(ts);
```

```sql
-- 事件備註與狀態歷程（migrations/0005_incident_events.sql）
CREATE TABLE IF NOT EXISTS incident_events (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  text TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incident_events_incident ON incident_events(incident_id, created_at);
```

```sql
CREATE TABLE IF NOT EXISTS failures (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_failures_open ON failures(resolved_at);
```

## 停用方式

以下設為「密鑰」，值為 `1`；刪除即恢復。使用密鑰是因為 Git 連動部署可能清除網頁介面設定的文字變數。

| 名稱 | 效果 |
|---|---|
| `WRITE_DISABLED` | 匯入、Webhook、改狀態停用；查詢照常 |
| `CORRELATION_DISABLED` | 告警照收，不自動建案；恢復後到系統頁按「補跑關聯」，系統會每次 40 筆接續處理到完成 |
| `AI_DISABLED` | 不呼叫 Workers AI，只用規則建議 |

## 失敗通知與人工覆核

- 消費者處理失敗會寫入 `failures`，總覽頁顯示紅色區塊；為站內通知，不會推播到手機。
- 覆核後可「補跑關聯」或「標記已覆核」（需 Token）。

## 復原

- Worker → 部署 → 回復前一版本。回復到 v1.1.x 版本後，需重新把 Queue 消費者設回 `oss-alarm-consumer`（待確認：尚未在使用者環境中執行）。
- `failures` 表為新增項目，舊版程式不使用，可保留。

## 狀態

本機整合測試、E2E、差異比對已通過。Cloudflare 實際部署：2026-12-26 以 v1.4.0 完成，`/api/health` 正常。Workers AI 實際呼叫：2026-12-26 於 v1.4.3 確認有產出摘要。

## 費用

未新增付費服務。帳戶方案為 Workers Free（2026-12-25 確認）。

部署後設定檢查：`wrangler.toml` 已設 `keep_vars = true`，後台文字變數不會被部署清除；Token 與停用開關一律使用密鑰。密鑰於 Git 連動部署後會保留（2026-12-26 確認）；以 `/api/health` 與讀取 API 是否回 401 驗證。
