1. 現況:v1.4.0 已於 2026-12-26 部署上線;/api/health 正常、未帶 Token 的查詢會被拒絕、GitHub Actions 首次執行成功。v1.4.2 重寫 README 並已上線;v1.4.3 調整桌機版面與顯示錯誤,待部署。
2. 治理/進行中的規則或框架:規則單一來源為 rules/rca_rules.yaml,修改後執行 rules/build.py;不含 MCP 寫入操作與真實 SNMP/syslog 接入;Token 只存於 Cloudflare 密鑰與使用者裝置。
3. 未結事項/下一步:刪除舊 Worker oss-alarm-consumer(線上匯入與背景彙整已於 2026-12-26 確認正常);規則檔與 v1.2 原檔核對(待確認)。


## v1.1（2026-12-13）

- IMPLEMENTED／本機 VERIFIED：併案、重送安全、寫入 Token、XSS、停用開關、失敗通知、雙版型。
- NOT RUN：Cloudflare 部署、Workers AI 實際呼叫、GitHub Actions、實機。
- 部署步驟：docs/DEPLOY.md

## v1.2.0 變更
- Queue 消費者併入主 Worker（`src/index.js` 匯出 `queue`），移除 `wrangler.consumer.toml`、`consumer.standalone.js`、`build_standalone.py`。
- `/api/health` 不再以 AI 繫結作為健康條件。
- 設定頁新增「補跑關聯」。
- 驗證：npm test 13/13、E2E 7/7、差異比對（相對 v1.1）僅 health 與警告文字兩處預期差異。Cloudflare 實際部署：NOT RUN。

## v1.2.1 變更
- `GET /api/*`（`/api/health` 除外）先驗證 Token 再查詢；錯誤回應新增 `code`（UNAUTHORIZED、NOT_CONFIGURED、WRITE_DISABLED、QUOTA_D1）。
- D1 額度用盡的錯誤轉為 503 與 QUOTA_D1。
- `/api/stats` 回報 `switches`（寫入、關聯、AI 停用狀態）。
- `migrations/0004_indexes.sql`：`incidents(created_at)`、`incidents(status, created_at)`、`alarms(ts)`。
- `wrangler.toml` 加 `keep_vars = true`；前端讀取請求帶 Token。
- 驗證：npm test 17/17。Cloudflare 實際部署與 D1 實機索引：NOT RUN。

## v1.3.0 變更
- `/api/incidents`：status、severity、site、q、sort、limit、offset；回傳 `alarm_count`、`max_severity`、`has_more`。
- `/api/alarms`：severity、since、until、q、incident_id、unassigned、offset；回傳 `has_more`。
- `/api/stats`：`hours` 視窗、嚴重度分布、每小時趨勢、站點排行、未歸類筆數、最後告警時間。
- 不變更資料表結構。參數說明見 `docs/API.md`。
- 驗證：npm test 21/21。Cloudflare 實際部署與實機讀取量：NOT RUN。

## v1.4.0 變更
- 新增 `/api/imports`、`/api/failures`、`POST /api/incidents/:id/notes`；`PATCH /api/incidents/:id` 支援 `expect`（409）並寫入歷程；詳情回傳 `events`。
- `migrations/0005_incident_events.sql`（備註與狀態歷程）。部署前需在 D1 Console 執行，內容見 `docs/DEPLOY.md`。
- `dist/index.html` 改為新介面（總覽、事件、告警、匯入、系統）：實際資料與示範資料雙模式；Token 只存在本機；各種狀態（未授權、額度用盡、連線失敗、資料過期、寫入停用、待關聯）有對應提示；CSV 匯入依所選時區換算，每 500 筆分批送出。
- 前端限制：事件載入最近 200 筆、告警載入近 48 小時最多 500 筆，超過時畫面提示；篩選與搜尋在已載入資料上進行（後端搜尋 API 已備，前端尚未使用，待確認是否需要）。
- 舊版介面（v1.2）由新介面取代；`docs/screenshots` 已更新為新介面截圖。
- 驗證：npm test 26/26；瀏覽器端對端 390px 與 1280px 各 23 項通過（本機 SQLite 模擬後端）；示範三種資料集 6 組通過。Cloudflare 實機：NOT RUN。
- 部署後驗證（2026-12-26）：Git 連動部署成功，密鑰保留，失敗佇列 `oss-alarm-ingest-dlq` 已存在。
- 待確認：實際 Cloudflare 環境的讀取量；Android Chrome 實機；時區預設台灣時間是否符合各來源資料；`ai_summary` 在 AI 未啟用時內容與規則建議相同。

## v1.4.2 變更
- README 依目前程式重寫；原 v1.0 內容與版本差異表移至 `docs/history/v1-records.md`，並列出與現況不符的項目。
- `npm run dev` 由 `wrangler pages dev dist` 改為 `wrangler dev`；原指令屬舊的 Pages 架構。本機以 Wrangler 執行：NOT RUN。
- 截圖改用示範模式的合成資料，新增事件頁。
- GitHub Actions 元件更新至 v7。v1.4.1 的用語修正併入本版。
- `dist/incident-status-test.html` 為早期測試頁，未送出 Token，因此無法更新狀態，但仍可公開開啟（v1.4.3 已移除）。

## v1.4.3 變更
後端
- 關聯與匯入改為整批讀寫。D1 免費方案每次執行最多 50 次查詢，原做法匯入 500 筆需 1,502 次，會導致歸類失敗；現在每則訊息處理 40 筆並接續送出，查詢次數不隨筆數增加。歸類規則不變，以測試比對分批與一次處理的結果相同。
- Queue `max_batch_size` 由 10 改為 1，避免多則訊息合計超過查詢上限。
- 搜尋關鍵字限制於 D1 的 50 位元組上限內。

介面
- 修正：注音輸入搜尋時文字重複、更新後事件明細清空、備註草稿遺失、Big5 與含逗號的 CSV 無法讀取、5,000 筆上限未檢查、切換資料來源時互相覆蓋、重複點擊送出兩次。
- 修正：`R-HW-001` 權重顯示由 70 更正為 80；根因候選依後端判定標示；AI 摘要與規則建議相同時顯示「未產出」；沒有對應規則時不再顯示權重。
- 新增：已解決事件可重新開啟、瀏覽器上一頁、確認視窗鍵盤操作、匯入後自動更新、各區域比較與區域篩選。
- 版面：桌機依寬度展開；總覽、篩選與系統頁精簡；嚴重度顏色調整以符合文字對比。
- 匯入歷史的略過筆數包含介面預先檢查出的錯誤列。

資料與檔案
- 示範資料改由 `scripts/build_demo.mjs` 產生，涵蓋三區 24 站與六種狀況。
- 移除 `dist/incident-status-test.html`：早期測試頁，未送出 Token，已無法使用。
- `journal_increment.md` 移至 `docs/history/journal-2026-07.md`。

驗證
- 本機：npm test 全部通過、操作檢查與六種寬度版面檢查通過。
- 線上（2026-12-26，v1.4.2）：登入、狀態變更、CSV 匯入 4 筆與背景彙整正常。
- NOT RUN：v1.4.3 線上部署、免費方案的大量匯入。
