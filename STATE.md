1. 現況:OSS Alarm Intelligence(純Cloudflare線第一個做深專案)骨架完成——SSOT三件式(rca_rules.yaml[ASSUME]/build.py/cross_validate.py 15組fixtures全過)、Workers路由(health/ingest/webhook/query)、Queue Consumer、D1 schema、ZeroKit Dashboard(alaakita-verify 8/8全綠)、README。
2. 治理/進行中的規則或框架:AlaAkita兩線並陳(v1.2不動 + 純CF新專案);本次禁改區為MCP寫入操作、真實SNMP/syslog接入(列README未來規劃);rca_rules.yaml標註[ASSUME]待使用者核對v1.2原始檔案後重新執行build.py。
3. 未結事項/下一步:使用者需上傳/核對v1.2真實rca_rules.yaml修正[ASSUME]內容;尚未實際wrangler部署驗證(僅本機語法與邏輯驗證);Dashboard尚未接上真實部署的API端點測試。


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
- 待確認：實際 Cloudflare 環境的讀取量；Android Chrome 實機；時區預設台灣時間是否符合各來源資料；`ai_summary` 在 AI 未啟用時內容與規則建議相同。
