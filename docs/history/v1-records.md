# 歷史紀錄（v1.0 至 v1.4）

本檔保存原 README 的早期內容，僅供追溯。現行說明以 [README](../../README.md) 為準。

## 與現況不符的項目

| 早期記載 | 現況 | 原因 |
|---|---|---|
| Pages Functions（`functions/api/`） | 已不使用 | 改為單一 Worker，入口為 `src/index.js` |
| 獨立的 Consumer Worker | 已不使用 | v1.2 併入主 Worker |
| 原始資料寫入 R2 | 未啟用 | R2 未開通；程式保留選用支援 |
| AC-5 離線快取 ✅ | v1.4.0 介面無此功能 | 介面改版後未保留；瀏覽器只保存 Token |
| AC-1「原始檔落地 R2」✅ | 該子項未啟用 | 同上，R2 未開通 |
| 查詢 API 公開 | 已改為需要 Token | v1.2.1 完成 |
| 部署為人工步驟 | 推送至 `main` 後自動部署 | 使用 Cloudflare Git 連動 |
| 本機指令 `wrangler pages dev dist` | 改為 `wrangler dev` | 原指令屬舊的 Pages 架構，不會執行目前的入口 |

以下為原文。

## 版本差異紀錄（v1.1）

| 原記載 | 現況與原因 |
|---|---|
| Pages + `functions/api/` | 改為單一 Worker，入口 `src/index.js` |
| Webhook 失敗即保留重試 | 另加固定 ID 與交易寫入，重送不重複 |
| 只有 Webhook 驗證 Token | 匯入與狀態變更也需 Token；未設定即停用 |
| 兩個 Worker（主 Worker＋手動貼上的 consumer） | v1.2 合併為單一 Worker：`fetch` 與 `queue` 同檔部署，不再需要 standalone 與 `wrangler.consumer.toml` |
| llama-3-8b-instruct | 該模型已停用，改用 `llama-3.1-8b-instruct-fast`，可用 `AI_MODEL` 覆寫 |
| AC-1 原始 CSV 落地 R2 | R2 未開通，略過；稽核紀錄的 `r2_ref` 存空字串 |


## 附錄：v1.0 原始紀錄


以 Cloudflare Serverless／Edge 架構實作，聚焦 OSS 告警智慧分析。

## 架構

```
CSV匯入 / Webhook
        │
   Workers (Hono-style routes, Pages Functions)
        │  ── 原始payload → R2
        ▼
   Queues (背景解析，避開同步逾時)
        │
   Consumer Worker
        │  ├── 正規化 (純函式 normalize.js，20項單元測試)
        │  ├── Alarm Correlation (rca_engine.js，SSOT生成)
        │  ├── Workers AI → RCA摘要 (8秒逾時 fallback 規則庫)
        │  └── 結構化結果 → D1
        ▼
   Dashboard (ZeroKit單檔HTML) ── D1為主，離線時 localStorage 備援
```

## 已知限制（待確認 需人工核對）

⚠️ **`rules/rca_rules.yaml` 的欄位結構為 `待確認`**，為重建版本，
非直接讀取 v1.2 原始 `rca_rules.yaml`。請比對 v1.2 的
`backend/rules/rca_rules.yaml` 與 `rules_loader.py` 驗證邏輯後修正本檔，
修正後重新執行 `rules/build.py` 重新生成引擎。

## 目錄結構

```
oss-alarm-intelligence/
├── rules/
│   ├── rca_rules.yaml       ← SSOT 唯一事實來源（待確認，待核對）
│   ├── build.py             ← 生成器：讀yaml，吐出 rca_engine.py + rca_engine.js
│   ├── rca_engine.py        ← 自動生成，禁止手改
│   ├── rca_engine.js        ← 自動生成，禁止手改
│   └── fixtures/
│       ├── cases.json       ← 15組測試樣本（含時間窗邊界值）
│       └── cross_validate.py ← Python版/JS版交叉驗證
├── workers/
│   ├── lib/
│   │   ├── normalize.js     ← 告警正規化純函式
│   │   └── csv_parse.js     ← 手刻CSV parser純函式
│   ├── routes/
│   │   ├── health.js
│   │   ├── ingest.js        ← AC-1 CSV匯入
│   │   ├── webhook.js       ← AC-2 Webhook
│   │   └── query.js         ← Dashboard查詢用
│   └── consumer.js          ← Queue Consumer，串接rca_engine.js + Workers AI
├── functions/api/
│   └── [[path]].js          ← Pages Functions統一路由入口
├── migrations/
│   └── 0001_init.sql        ← D1 schema (alarms/incidents/import_batches)
├── dist/
│   └── index.html           ← Dashboard（ZeroKit風格，已過alaakita-verify 8/8）
├── tests/
│   ├── normalize.test.js    ← 20項測試全過
│   └── csv_parse.test.js    ← 9項測試全過
└── wrangler.toml
```

## 部署步驟

單一 Worker（`wrangler.toml`）同時提供儀表板、API 與 Queue 消費者，部署只有一條路徑。

### 路線A：有終端（wrangler CLI）

```bash
npm install -g wrangler && wrangler login
wrangler d1 create oss-alarm-db            # 回傳的 database_id 填入 wrangler.toml
wrangler d1 migrations apply oss-alarm-db --remote
wrangler queues create oss-alarm-ingest-queue
wrangler queues create oss-alarm-ingest-dlq
wrangler secret put INGEST_TOKEN            # 互動輸入，不寫入檔案
wrangler deploy                             # 儀表板、API、Queue 消費者一次部署
```

本機開發：`.dev.vars` 放測試用 Token（已列入 `.gitignore`），執行 `wrangler dev`。

### 路線B：只有手機（Cloudflare 網頁介面 + Git 連動）

步驟見 `docs/DEPLOY.md`。主 Worker 連接 GitHub 後，合併到主分支即自動部署，無需手動貼上程式碼。

## 驗收條件對照（SDD）

| AC | 內容 | 狀態 |
|---|---|---|
| AC-1 | CSV匯入：imported+skipped=總筆數、原始檔落地R2不覆寫、正規化純函式 | ✅ |
| AC-2 | Webhook：立即回202、原始payload先進Queue | ✅ |
| AC-3 | 時間窗關聯：讀規則庫非寫死、純函式deterministic | ✅（待確認規則內容待核對） |
| AC-4 | AI摘要：逾時/失敗自動fallback、繁中台灣用語 | ✅ |
| AC-5 | 離線快取：明確標示「離線快取模式」+ 時間戳 | ✅ |

## 未做（Non-goals）

- ❌ MCP寫入操作 / Agent自動改資料（guardrail風險最高，未來規劃）
- ❌ 真實SNMP/syslog接入（第一版僅CSV匯入+webhook）
- ❌ 未動 v1.2 任何檔案
