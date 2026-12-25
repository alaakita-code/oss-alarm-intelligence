# OSS Alarm Intelligence — Cloudflare 純邊緣運算作品線

![test](https://github.com/alaakita-code/oss-alarm-intelligence/actions/workflows/test.yml/badge.svg)

## Problem Statement

同一站點的故障常在短時間內觸發多筆告警。本專案依站點與 15 分鐘時間窗把告警併成 Incident，依規則權重排出根因候選，供人工判斷。

## Architecture

```text
CSV  ─ handleIngestCsv ─► D1 ─┐
                              ├─► Queue ─► queue()（同一 Worker）─► correlate
Webhook ─ handleWebhook ──────┘                 │              ├ joinExisting
          （requireWrite）                       │              └ createIncident
                                  recordFailure ◄┘（失敗）          │
Dashboard ◄─ handleStats / handleList* ◄──────── D1 ◄──────────────┘
```

| 檔案 | 職責 |
|---|---|
| `src/index.js` | 路由表與 CORS |
| `workers/routes/` | 各 API；`ingest.js` 分為 `parseRows`、`excludeExisting`、`backupToR2`、`insertAlarms` |
| `workers/consumer.js` | 訊息分派、失敗紀錄 |
| `workers/lib/correlate.js` | 併案與建案 |
| `workers/lib/ai.js`、`auth.js`、`http.js` | AI 摘要、寫入守衛、共用回應 |

## Tech Stack

Cloudflare Workers（Static Assets）、D1、Queues、Workers AI（選用）、ES5 單檔前端、Python（規則生成與交叉驗證）、Node 22 `node:test` 與 `node:sqlite`。

## Features

- CSV 匯入、Webhook、重複告警略過
- 時間窗併案：同站、時間窗內、未解決的事件併入；重送不重複建立
- 寫入需 Token、停用開關、背景失敗通知與人工覆核
- 手機底部功能列、桌機側欄
- 操作介面（v1.4.0）：總覽、事件（搜尋、篩選、排序、歸類原因與時間軸、狀態歷程、備註）、告警、匯入預覽與歷史、系統與覆核；讀取與寫入皆需 Token；另有示範模式（合成資料）

| 手機 | 桌機 |
|---|---|
| ![手機總覽](docs/screenshots/mobile-overview.png) | ![桌機總覽](docs/screenshots/desktop-overview.png) |

## How to Run

- 雲端部署：見 [docs/DEPLOY.md](docs/DEPLOY.md)
- 本機：`npm run dev`（需 wrangler；v1.1 未以 wrangler 實跑，待確認）
- Docker：待確認（未提供 Dockerfile，Workers 執行環境非容器部署）

## Testing

`npm test`（本專案使用 Node 測試執行器，非 pytest）。需 Node 22 以上與 Python 3。覆蓋率：待確認（未量測）。

## CI/CD

`.github/workflows/test.yml` 於 push 與 PR 執行 `npm test`。GitHub 上首次執行結果：待確認。部署為人工步驟。

## Results

本機執行：normalize 20/20、CSV 解析 9/9、規則交叉驗證 15 組、整合測試 12/12。以上為本機模擬環境，非 Cloudflare 實機驗收。

v1.4.0：整合測試 25/25；瀏覽器端對端（390px、1280px，各 23 項檢查，含 Token、事件處理、匯入、額度用盡與寫入停用狀態）本機通過，未納入 CI。

## Future Improvements

- 規則檔與 v1.2 原檔核對（待確認）
- 不含時區的時間字串目前依 UTC 解讀，是否改為台灣時間需決定
- 無法辨識的嚴重度目前視為 `warning`，未提示
- 查詢 API 目前公開；放入真實資料前需加上驗證
- 大批匯入在免費方案的單次執行上限（待確認）

## 版本差異紀錄（v1.1）

| 原記載 | 現況與原因 |
|---|---|
| Pages + `functions/api/` | 改為單一 Worker，入口 `src/index.js` |
| Webhook 失敗即保留重試 | 另加固定 ID 與交易寫入，重送不重複 |
| 只有 Webhook 驗證 Token | 匯入與狀態變更也需 Token；未設定即停用 |
| 兩個 Worker（主 Worker＋手動貼上的 consumer） | v1.2 合併為單一 Worker：`fetch` 與 `queue` 同檔部署，不再需要 standalone 與 `wrangler.consumer.toml` |
| llama-3-8b-instruct | 該模型已停用，改用 `llama-3.1-8b-instruct-fast`，可用 `AI_MODEL` 覆寫 |
| AC-1 原始 CSV 落地 R2 | R2 未開通，略過；稽核紀錄的 `r2_ref` 存空字串 |

---

## 附錄：v1.0 原始紀錄


ALAAKITA 企業級作品集的第二條產品線：不動 v1.2（FastAPI + PostgreSQL），
新開一條純 Cloudflare Serverless/Edge 專案，聚焦 OSS 告警智慧分析單一場景做深。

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

⚠️ **`rules/rca_rules.yaml` 的欄位結構為 `待確認`**，是依過去對話片段重建，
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

## 未做（依 session 開場核可的禁改區/Non-goals）

- ❌ MCP寫入操作 / Agent自動改資料（guardrail風險最高，未來規劃）
- ❌ 真實SNMP/syslog接入（第一版僅CSV匯入+webhook）
- ❌ 未動 v1.2 任何檔案
