# 查詢與管理 API（v1.4.3）

所有 GET 端點（`/api/health` 除外）需帶標頭 `X-Ingest-Token`。錯誤回應格式：`{ "ok": false, "error": "…", "code": "…" }`。

| code | HTTP | 意義 |
|---|---|---|
| UNAUTHORIZED | 401 | Token 缺少或錯誤 |
| NOT_CONFIGURED | 503 | 伺服器尚未設定 `INGEST_TOKEN` |
| WRITE_DISABLED | 503 | 寫入開關停用 |
| QUOTA_D1 | 503 | D1 免費額度用盡，台灣時間 08:00 重置 |
| BAD_PARAM | 400 | 查詢參數不合法 |

## GET /api/incidents
| 參數 | 說明 |
|---|---|
| status | open、acknowledged、resolved |
| severity | critical、major、minor、warning（事件內含該嚴重度的告警） |
| site | 站點代碼 |
| q | 關鍵字（事件編號、站點、建議、AI 摘要），最長 48 位元組（中文約 16 字），`%`、`_` 視為一般字元 |
| sort | created_desc（預設）、created_asc、updated_desc |
| limit、offset | 預設 50、最多 200；offset 最多 10000 |

回應：`incidents`（含 `alarm_count`、`max_severity`、`root_text` 根因告警描述）、`has_more`、`offset`、`limit`。

## GET /api/alarms
| 參數 | 說明 |
|---|---|
| site_id、severity、incident_id | 精確比對 |
| unassigned | `1` 只列尚未歸類的告警 |
| since、until | unix 秒數（含） |
| q | 關鍵字（原始描述） |
| limit、offset | 預設 100、最多 500；offset 最多 10000 |

回應：`alarms`（依時間新到舊）、`has_more`、`offset`、`limit`。

## GET /api/stats
參數 `hours`：統計視窗，預設 24、最多 168。回應：

- 事件各狀態筆數：`total`、`open`、`acknowledged`、`resolved`
- `severity`：視窗內各嚴重度告警數
- `trend`：每小時筆數（`hour_ts`、`count`，無告警的小時不列出）
- `top_sites`：視窗內告警最多的前 5 站
- `unassigned`、`last_alarm_ts`、`now`
- `failures`：未覆核的背景失敗；`switches`：停用開關狀態

## 讀取量
視窗統計僅掃描視窗內的告警（`idx_alarms_ts`）；事件列表排序走 `idx_incidents_created`。事件列表的 `alarm_count` 與 `max_severity` 以事件編號索引逐筆計算，筆數受 `limit` 限制。

## GET /api/incidents/:id
回應：`incident`、`alarms`（依時間）、`events`（狀態變更與備註歷程，`kind` 為 `status` 或 `note`）。

## PATCH /api/incidents/:id
body：`{ "status": "open|acknowledged|resolved", "expect": "（選填）呼叫端看到的舊狀態" }`。`expect` 與目前狀態不符回 409（`CONFLICT`）。狀態有變更才寫入歷程。

## POST /api/incidents/:id/notes
body：`{ "text": "…" }`，1 到 500 字。成功回 201。

## GET /api/imports
參數 `limit`（預設 20、最多 100）、`offset`。回應：`imports`（`filename`、`imported_count`、`skipped_count`、`error_count`、前 20 筆 `errors`、`created_at`）、`has_more`。

## GET /api/failures
參數 `open`（預設 1 只列未覆核；`0` 含已覆核）、`limit`。`detail` 截斷為 200 字。覆核用 `POST /api/failures/resolve`。
