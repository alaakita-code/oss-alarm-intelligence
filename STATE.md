1. 現況:v1.4.5 已於 2026-12-26 部署上線,桌機與手機實際資料畫面已確認;v1.4.6 修正讀取端點可略過 Token 的漏洞並放大桌機字級,待部署。
2. 治理/進行中的規則或框架:規則單一來源為 rules/rca_rules.yaml,修改後執行 rules/build.py;不含 MCP 寫入操作與真實 SNMP/syslog 接入;Token 只存於 Cloudflare 密鑰與使用者裝置。
3. 未結事項/下一步:v1.4.6 部署後確認未帶 Token 的 POST 已被拒絕、桌機字級;AI 新提示詞的線上效果;線上大量匯入;規則檔與 v1.2 原檔核對(待確認)。舊 Worker oss-alarm-consumer 已於 2026-12-26 刪除。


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
- 線上（2026-12-26，v1.4.3）：部署、匯入與背景彙整正常；AI 摘要有產出。
- NOT RUN：免費方案的大量匯入。

## v1.4.4 變更
版面
- 事件清單每列高度一致；桌機改為單行，未選取事件時清單使用全部寬度，不再保留空白欄。
- 事件明細：處理建議移至右欄上方；清單可獨立捲動，開啟與返回時保留位置。寬度 700 至 999px 改為單頁顯示明細。
- 告警描述以「 | 」分隔時，標題與設備、錯誤碼、次數分開顯示。
- 總覽待處理清單精簡為兩行，趨勢圖加寬並加上時間刻度。手機版移除與底部功能列重複的返回按鈕。

內容
- 沒有對應規則的事件改標「最早告警」，不再標為根因候選。
- 示範模式的「Queue 積壓」改為「待關聯」，與正式模式一致；桌機並列時的篩選選單不再切字。
- 補充說明：告警頁的時間範圍、統計依據、確認與解決的差別、匯入檔來源；系統頁顯示介面版本。
- AI 摘要的條列符號轉為清單；提示詞指定台灣電信用語，「基站」改為「基地台」。既有摘要內容不變。

驗證
- 本機：npm test 全部通過；8 種寬度共 272 項介面檢查通過。
- 線上（2026-12-26）：部署正常；Android 手機實機版面正常。桌機實際資料畫面待確認。

## v1.4.5 變更
來源：v1.4.4 手機實機檢查。
- AI 摘要曾建議停止所有電信設備運作。改為：提示詞限定檢查與確認項目；摘要含停機、斷電或重新啟動類建議時改用規則建議；既有的這類摘要在介面隱藏，資料庫內容不變。前後端判斷式由測試確認一致。
- 首次載入時誤顯示「尚無資料」「無法連線」，改為「載入中」。
- 告警時間軸補上發生日期，避免與事件建立時間混淆。
- 事件只有 1 筆告警時，歸類說明改為對應文字。
- AI 摘要的數字條列轉為清單，「建議…」另起一段；事件建立時間不再拆行；補上分頁圖示。

驗證
- 本機：npm test 全部通過（整合測試 34 項）；8 種寬度共 344 項介面檢查通過。
- 線上（2026-12-26）：部署正常；停機類摘要已隱藏，發生日期正常顯示。
- NOT RUN：AI 新提示詞的實際產出。

## v1.4.6 變更
安全
- 讀取端點原本只對 GET 驗證 Token，改用 POST、PUT、DELETE 或 HEAD 可不帶 Token 讀取告警、事件、統計、匯入歷史與失敗清單（線上 v1.4.0 至 v1.4.5；寫入端點不受影響）。改為預設拒絕：除健康檢查與寫入路由外只接受 GET／HEAD，且一律先驗證 Token。回歸測試在修正前失敗、修正後通過。

介面
- 桌機字級放大：說明文字 12px 改為 14px，內文 13 至 14px 改為 15 至 16px（寬度 1250px 以上）；1000 至 1249px 為 13 至 15px。欄寬與按鈕依比例調整，手機與平板不變。
- 清單與明細並列的門檻由 1000px 改為 1250px；1000 至 1249px 的清單改為兩行。
- 既有 AI 摘要中的「基站」於顯示時改為「基地台」。過長的站點代碼可停留滑鼠查看全名。

驗證
- 本機：npm test 全部通過（整合測試 35 項）；10 種寬度 430 項介面檢查、5 種寬度 120 項例外狀況檢查通過。
- NOT RUN：線上部署。
