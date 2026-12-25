# OSS Alarm Intelligence

電信網管（OSS）告警的彙整與根因候選分析平台，部署於 Cloudflare Workers。

[![test](https://github.com/alaakita-code/oss-alarm-intelligence/actions/workflows/test.yml/badge.svg)](https://github.com/alaakita-code/oss-alarm-intelligence/actions/workflows/test.yml)

**線上網站**：<https://oss-alarm-intelligence.alaakita.workers.dev>　首頁選「改看示範資料」即可瀏覽，不需 Token。

## Problem Statement

站點發生故障時，常在數分鐘內接連產生多筆告警。例如傳輸中斷後，同站的小區也會陸續離線。值班人員需要從中判斷哪些屬於同一事件，以及應先處理哪一項。

本平台依「站點」與「15 分鐘時間窗」將告警彙整為事件，再依規則權重列出根因候選與處理建議。根因候選供人工判斷，系統不會自動執行任何修復動作。

## Architecture

```mermaid
flowchart TB
  csv["CSV 檔案"] --> ingest["handleIngestCsv<br/>正規化、去除重複"]
  hook["外部系統 Webhook"] --> webhook["handleWebhook<br/>檢查後立即回應 202"]
  ingest --> d1[("D1 資料庫")]
  ingest -->|"批次編號"| queue["Queue"]
  webhook -->|"告警內容"| queue
  queue --> consumer["handleQueue<br/>背景處理"]
  consumer --> correlate["correlate<br/>併入既有事件或建立新事件"]
  rules["rca_rules.yaml<br/>規則"] --> correlate
  correlate --> ai["generateAiSummary<br/>逾時或失敗時改用規則建議"]
  ai --> d1
  consumer -->|"處理失敗"| failures["failures 資料表<br/>待人工覆核"]
  d1 --> query["查詢 API"]
  query --> ui["操作介面"]
```

網頁、API 與背景處理由同一個 Worker 提供，一次部署即可全部更新。

### 事件彙整規則

1. 告警先嘗試併入同站點、未解決，且與該事件最早告警相差 15 分鐘（含）以內的事件。
2. 沒有符合的事件時建立新事件。時間窗固定以最早一筆為基準，不會隨後續告警延長。
3. 事件內權重最高的規則為根因候選。後續併入的告警權重更高時，根因候選隨之更新。沒有符合的規則時不推測根因，介面只標示最早的告警，由人工判斷。

| 規則 | 類別 | 權重 | 符合的告警描述（擇一） |
|---|---|---:|---|
| `R-TX-001` | 傳輸 | 100 | 傳輸中斷、傳輸異常、Transmission … Down／Fail |
| `R-PWR-001` | 電力 | 90 | 電力異常、市電中斷、Power … Fail／Loss |
| `R-HW-001` | 硬體 | 80 | 硬體故障、板卡異常、Hardware … Fault |
| `R-CELL-001` | 小區 | 60 | 小區離線、Cell … Down／Offline |
| `R-DEFAULT` | 未分類 | 10 | 其他，建議人工判斷 |

規則定義於 `rules/rca_rules.yaml`，由 `rules/build.py` 產生 JavaScript 與 Python 兩版引擎，並以同一組測試資料比對輸出是否一致。

### 目錄

| 路徑 | 內容 |
|---|---|
| `src/index.js` | Worker 入口：路由、讀取驗證、CORS、Queue 處理器 |
| `workers/routes/` | API：匯入、Webhook、查詢與事件處理、健康檢查 |
| `workers/consumer.js` | Queue 訊息處理與失敗紀錄 |
| `workers/lib/` | 事件彙整、AI 摘要、Token 驗證、CSV 解析、正規化 |
| `rules/` | 規則定義、引擎產生器與交叉驗證資料 |
| `migrations/` | D1 資料表與索引 |
| `dist/` | 操作介面（`index.html`）與示範資料（`demo-data.js`） |
| `scripts/build_demo.mjs` | 示範資料產生器：合成告警經正式規則引擎歸類 |
| `tests/` | 單元測試與整合測試 |

## Tech Stack

| 類別 | 技術 |
|---|---|
| 執行環境 | Cloudflare Workers、Static Assets |
| 資料庫 | Cloudflare D1（SQLite） |
| 背景處理 | Cloudflare Queues，失敗重試 3 次後移入失敗佇列 |
| AI 摘要（選用） | Workers AI，預設 `llama-3.1-8b-instruct-fast` |
| 前端 | HTML、CSS、JavaScript，無框架、無外部套件 |
| 規則產生與驗證 | Python 3 |
| 測試 | Node.js 22 `node:test`、`node:sqlite` |

## Features

- **log 銜接**：可接收 [log-alert-classifier](https://github.com/alaakita-code/log-alert-classifier) 整理後的告警。
- **資料匯入**：CSV 上傳（UTF-8、Big5）與 Webhook；站點、描述、時間三者相同視為重複並略過。
- **事件彙整**：依時間窗與規則自動彙整，訊息重送不會重複建立事件。
- **匯入後自動更新**：背景彙整完成後，畫面自動顯示新事件。
- **事件處理**：搜尋、篩選、排序、狀態變更與復原、備註與歷程。
- **營運總覽**：待處理事件、嚴重度分布、24 小時趨勢、各區域比較、告警最多的站點。
- **存取控制**：除健康檢查外，所有 API 皆需 Token。
- **停用開關**：可分別停用寫入、事件彙整與 AI。
- **失敗覆核**：背景處理失敗會留下紀錄，可人工覆核或補跑。
- **示範模式**：以合成資料操作完整介面，不讀寫資料庫，內容見下方「示範資料」。

| 畫面 | 桌機 | 手機 |
|---|---|---|
| 總覽 | ![桌機總覽](docs/screenshots/desktop-overview.png) | ![手機總覽](docs/screenshots/mobile-overview.png) |
| 事件 | ![桌機事件](docs/screenshots/desktop-incidents.png) | ![手機事件](docs/screenshots/mobile-incidents.png) |

截圖使用示範模式的合成資料。

### 操作方式

| 想做的事 | 位置 |
|---|---|
| 設定 Token、切換示範資料、查看服務狀態 | 系統 |
| 查看待處理事件與整體狀況 | 總覽 |
| 搜尋、篩選並開啟事件 | 事件；點選任一列開啟明細 |
| 判斷歸類原因與處理建議 | 事件明細：時間窗、告警時間軸、規則建議與 AI 摘要 |
| 變更狀態、留下備註 | 事件明細；手機使用底部功能列 |
| 查看近 48 小時的原始告警 | 告警；較早的告警由事件明細查看 |
| 上傳 CSV | 匯入；確認前可預覽錯誤列 |

- **確認**表示已有人接手處理；**解決**表示結案，之後同站點的新告警會另開新事件。
- 統計圖表依告警發生時間計算。匯入較早的告警時，事件會出現在事件頁，但不計入近 24 小時統計。
- AI 摘要由語言模型產生，可能有誤，僅供參考；根因候選由規則決定。摘要若含停機、斷電或重新啟動類建議，系統不予採用；既有的這類摘要在介面上隱藏。
- 寬度 1250px 以上時清單與明細並列；較窄時分頁顯示。

### 示範資料

北、中、南三區各 8 站、共 24 站，過去 7 天的 148 筆合成告警，經正式規則引擎整理為 62 筆事件，需查看的項目減少 58%。此比例取決於示範資料的組成，不代表實際環境的成效。

| 狀況 | 事件數 | 觀察重點 |
|---|---:|---|
| 區域性斷線 | 6 | 北區 6 站相繼中斷，系統依站點各立一筆，需人工判斷是否為同一線路 |
| 單站反覆告警 | 6 | 間隔超過 15 分鐘，各自成案 |
| 根因較晚出現 | 2 | 根因候選改為權重較高的後到告警 |
| 15 分鐘邊界 | 2 | 剛好 15 分鐘併入，多 1 秒另立事件 |
| 一次多種告警 | 2 | 依權重排出根因候選 |
| 沒有對應規則 | 3 | 標示為需人工判斷 |
| 一般事件 | 41 | 平均分布於三區，作為比較基準 |

相同內容的 CSV 位於 [docs/samples/demo-alarms.csv](docs/samples/demo-alarms.csv)。調整 `scripts/build_demo.mjs` 的 `FILL` 後執行 `npm run build:demo`，可改變一般事件的數量。

### CSV 格式

| 欄位 | 必填 | 說明 |
|---|---|---|
| `site_id` | 是 | 站點代碼 |
| `description` | 是 | 告警描述，用於規則比對 |
| `timestamp` | 是 | 告警時間 |
| `severity` | 否 | `critical`、`major`、`minor`、`warning`；無法辨識時視為 `warning` |

```csv
site_id,description,severity,timestamp
TPE-A03,傳輸中斷,critical,2026-12-25 09:12:00
TPE-A03,小區離線,major,2026-12-25 09:14:10
```

- 上限：檔案 2 MB；API 每次 5,000 筆，介面會自動以每 500 筆分批送出。
- 未標示時區的時間：從介面匯入時依所選時區換算，預設台灣時間；直接呼叫 API 時視為 UTC。

API 參數與回應格式見 [docs/API.md](docs/API.md)。

## How to Run

### 本機

需要 Node.js 22 以上。

先在專案根目錄建立 `.dev.vars`（UTF-8 編碼），內容如下：

```text
INGEST_TOKEN=dev-token
```

再執行：

```bash
npm install
npm run db:migrate:local
npm run dev
```

`.dev.vars` 已列入 `.gitignore`。本機以 Wrangler 完整執行：NOT RUN，待確認；目前以下方整合測試驗證 API 與背景處理。

### 首次部署至 Cloudflare

需要 Cloudflare 帳號。使用自己的帳號部署時，須將 `wrangler.toml` 的 `database_id` 改為建立資料庫後取得的值。

```bash
npx wrangler login
npm run db:create
npm run db:migrate:remote
npm run queue:create
npx wrangler secret put INGEST_TOKEN
npm run deploy
```

部署後開啟網站的「系統」頁填入相同的 Token。升級、停用開關與復原方式見 [docs/DEPLOY.md](docs/DEPLOY.md)。

### Docker

不適用。本專案執行於 Cloudflare Workers，未提供容器映像。

## Testing

需要 Node.js 22 以上與 Python 3，不需安裝其他套件，也不需連線至 Cloudflare。

```bash
npm test
```

| 測試 | 數量 | 範圍 |
|---|---:|---|
| 正規化 | 20 項檢查 | 欄位名稱、嚴重度、時間格式 |
| CSV 解析 | 9 項檢查 | 引號、換行、空白列 |
| 規則引擎 | 15 組 | JavaScript 與 Python 版輸出一致，含時間窗邊界 |
| 整合測試 | 35 項 | API、Token、事件彙整、重送、失敗紀錄、查詢次數上限、示範資料與後端結果一致 |

整合測試以 `node:sqlite` 執行實際的 `migrations/`，Queue 與 AI 為模擬。測試覆蓋率：未量測，待確認。

## CI/CD

- **測試**：GitHub Actions 於每次 push 與 PR 執行 `npm test`。
- **部署**：推送至 `main` 後，由 Cloudflare Git 連動自動部署。
- 兩者各自執行，測試失敗**不會**阻擋部署，因此須先確認測試通過再推送至 `main`。

## Results

| 項目 | 結果 | 環境 |
|---|---|---|
| 自動測試 | 全部通過 | 本機與 GitHub Actions |
| 介面操作檢查 | 查詢、開啟明細、確認、解決、重新開啟、備註、匯入預覽、上一頁、三種示範資料、載入中畫面、AI 摘要安全檢查，共 430 項通過（v1.4.6）；注音輸入為 v1.4.3 的檢查結果 | 本機模擬後端 |
| 版面檢查（320 至 1920px，10 種寬度） | 無橫向溢出、重疊與標籤換行，列高一致；桌機最小字級 13px（1000px 起）、14px（1250px 起）（v1.4.6）；文字對比達 4.5:1 為 v1.4.3 的檢查結果 | 本機瀏覽器 |
| 例外狀況檢查 | 未設定或錯誤的 Token、伺服器錯誤、額度用盡、斷線與恢復、查無結果、草稿保留、Big5 匯入、重複送出、200 筆長文字，共 120 項通過（v1.4.6，5 種寬度） | 本機模擬後端 |
| 匯入 500 筆的單次 D1 查詢次數 | 由 1,502 次降至 50 次以內 | 本機模擬後端 |
| 健康檢查 | D1、Queue 正常，AI 已繫結 | 線上，2026-12-26 |
| 未帶 Token 查詢 | GET 回應 401（線上，2026-12-26）；其他 HTTP 方法於 v1.4.6 修正為拒絕存取，線上待確認 | 線上與本機 |
| 登入後的資料顯示與狀態變更 | 既有 3 筆事件正常顯示，確認與解決正常寫入 | 線上，2026-12-26 |
| CSV 匯入與事件彙整 | 範例 6 筆：匯入 4 筆、略過 2 筆錯誤資料，產生 3 筆事件，與預期一致 | 線上，2026-12-26 |
| log-alert-classifier 銜接 | 送出 16 筆，匯入 16 筆；歸類結果與本機一致 | 線上，2026-12-26（v1.4.3） |
| AI 摘要實際產出 | 已產出；內容含非台灣用語與條列符號，部分摘要含停機類建議。v1.4.5 已加入安全檢查並調整提示與顯示方式，線上效果待確認 | 線上，2026-12-26（v1.4.3） |

根因候選的準確率尚未以標註資料評估。

### 已知限制

- 尚未在 Cloudflare 免費方案實測大量匯入；單次執行的 CPU 時間是否足夠，待確認。
- 規則僅涵蓋四類常見告警，描述須符合既有字樣；15 分鐘時間窗與權重尚未以實際資料校正。
- 介面一次載入最近 200 筆事件，以及近 48 小時內最多 500 筆告警；篩選與搜尋限於已載入的資料。
- 所有使用者共用同一組 Token，沒有個人帳號與權限區分。
- 失敗通知僅顯示於站內，不會主動推播。
- 已寫入的告警與事件無法由介面刪除。
- 實機已確認：Android 手機（v1.4.4）、Windows Chrome（v1.4.5，字級於 v1.4.6 放大）；其他機型、iPhone 與其他瀏覽器尚未確認。
- AI 摘要的安全檢查以關鍵字判斷，無法涵蓋所有不當建議，仍須由人員判斷。

## Future Improvements

- 以標註資料評估根因候選的準確率，並校正時間窗與規則權重。
- 擴充規則，涵蓋環境、時鐘同步等告警類型。
- 測試通過後才允許部署。
- 介面改用後端搜尋，支援查詢較早的資料。

---

版本紀錄見 [STATE.md](STATE.md)，早期設計內容見 [docs/history/v1-records.md](docs/history/v1-records.md)。
