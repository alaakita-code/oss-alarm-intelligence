// workers/routes/ingest.js
// 對應 AC-1: CSV 匯入
//   - 回應含 {imported, skipped, errors[]}, imported+skipped = 總筆數
//   - 原始CSV完整落地R2(選用,key含時間戳,不覆寫)
//   - 每筆寫入D1前先正規化
//   - batch_id 為批次關聯鍵（不依賴r2_ref，r2_ref可能因R2未綁定而為NULL）
//   - 單批筆數上限保護，避免超大檔案撞到記憶體/CPU/D1 batch上限而整包默默失敗
//   - 若整批100%正規化失敗，回明確提示（多半是CSV欄位名稱對不上）
//   - 錯誤分層：alarms寫入D1是核心路徑，失敗才算真失敗；
//     R2備份、import_batches稽核紀錄、Queue送出關聯分析為best-effort，
//     個別失敗不中斷主流程，但會在回應中以warnings告知使用者
//   - 重複告警偵測：以「site_id + raw_text + ts」三者完全相同視為同一筆重複，
//     分兩層檢查——同批次內部自我重複、以及跟資料庫既有紀錄的跨批次重複，
//     兩者皆視為skipped並在errors中標明原因，不會重複寫入或重複觸發關聯分析

import { csvTextToObjects } from '../lib/csv_parse.js';
import { normalizeAlarmRow } from '../lib/normalize.js';
import { guardWrite } from '../lib/auth.js';
import { jsonRes, errorRes, nowSec } from '../lib/http.js';

// 單批最大匯入筆數。超過就明確拒絕，而不是讓它撞到D1/Worker限制默默失敗。
var MAX_ROWS_PER_IMPORT = 5000;

// 跨批次重複檢查時，site_id IN (...) 查詢每批最多帶入的參數數量，
// 避免單次SQL參數過多（D1/SQLite有參數數量上限），超過就分批查詢再合併結果。
// D1 單一查詢最多 100 個綁定參數（另有 minTs、maxTs 兩個）
var DEDUPE_QUERY_CHUNK_SIZE = 90;

var MAX_FILE_BYTES = 2 * 1024 * 1024;

function uuid() {
  return crypto.randomUUID();
}

function dedupeKey(siteId, rawText, ts) {
  return siteId + '|' + rawText + '|' + ts;
}

function chunkArray(arr, size) {
  var chunks = [];
  for (var i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

// best-effort記錄批次稽核資料。失敗不拋出，回傳boolean供呼叫端組裝警告訊息。
async function tryRecordImportBatch(env, batchId, filename, importedCount, skippedCount, errors, r2Key, createdAt) {
  try {
    await env.DB.prepare(
      'INSERT INTO import_batches (id, filename, imported_count, skipped_count, errors_json, r2_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(batchId, filename, importedCount, skippedCount, JSON.stringify(errors), r2Key || '', createdAt).run();
    return true;
  } catch (e) {
    return false;
  }
}

// 查詢資料庫中既有的告警，比對「site_id + raw_text + ts」是否已存在。
// best-effort：查詢失敗時回傳null（呼叫端會略過跨批次重複檢查並附上警告，不阻擋匯入）。
async function fetchExistingKeys(env, siteIds, minTs, maxTs) {
  if (siteIds.length === 0) return new Set();
  var existingKeys = new Set();
  var chunks = chunkArray(siteIds, DEDUPE_QUERY_CHUNK_SIZE);
  for (var c = 0; c < chunks.length; c++) {
    var chunk = chunks[c];
    var placeholders = chunk.map(function () { return '?'; }).join(',');
    var sql = 'SELECT site_id, raw_text, ts FROM alarms WHERE site_id IN (' + placeholders + ') AND ts >= ? AND ts <= ?';
    var stmt = env.DB.prepare(sql);
    var bindArgs = chunk.concat([minTs, maxTs]);
    var res = await stmt.bind.apply(stmt, bindArgs).all();
    var rows = (res && res.results) || [];
    for (var r = 0; r < rows.length; r++) {
      existingKeys.add(dedupeKey(rows[r].site_id, rows[r].raw_text, rows[r].ts));
    }
  }
  return existingKeys;
}

// 逐列正規化，並排除同批次內的重複列
function parseRows(rawRows) {
  var errors = [];
  var candidates = []; // { row_index, alarm, key }
  var seen = new Set();
  var formatValidCount = 0;

  rawRows.forEach(function (row, i) {
    var result = normalizeAlarmRow(row);
    if (!result.ok) {
      errors.push({ row_index: i, error: result.error });
      return;
    }
    formatValidCount++;
    var alarm = result.alarm;
    var key = dedupeKey(alarm.site_id, alarm.raw_text, alarm.ts);
    if (seen.has(key)) {
      errors.push({ row_index: i, error: '重複告警（與同批次內其他列重複），已跳過' });
      return;
    }
    seen.add(key);
    candidates.push({ row_index: i, alarm: alarm, key: key });
  });

  return { candidates: candidates, errors: errors, formatValidCount: formatValidCount };
}

// 排除資料庫已有的告警；比對查詢失敗時保留全部並附警告
async function excludeExisting(env, candidates, errors, warnings) {
  var siteIds = Array.from(new Set(candidates.map(function (c) { return c.alarm.site_id; })));
  var minTs = candidates.reduce(function (m, c) { return Math.min(m, c.alarm.ts); }, Infinity);
  var maxTs = candidates.reduce(function (m, c) { return Math.max(m, c.alarm.ts); }, -Infinity);
  var existing;
  try {
    existing = await fetchExistingKeys(env, siteIds, minTs, maxTs);
  } catch (e) {
    warnings.push('跨批次重複比對查詢失敗，本批已略過重複檢查直接匯入，請留意是否有重複資料');
    return candidates;
  }
  return candidates.filter(function (c) {
    if (!existing.has(c.key)) return true;
    errors.push({ row_index: c.row_index, error: '重複告警（資料庫中已有相同站點/內容/時間的紀錄），已跳過' });
    return false;
  });
}

// 原始 CSV 備份至 R2（選用，失敗只附警告）
async function backupToR2(env, batchId, text, warnings) {
  if (!env.RAW_BUCKET) return null;
  var key = 'raw-csv/' + new Date().toISOString().replace(/[:.]/g, '-') + '_' + batchId + '.csv';
  try {
    await env.RAW_BUCKET.put(key, text);
    return key;
  } catch (e) {
    warnings.push('原始CSV備份至R2失敗，不影響本次匯入結果');
    return null;
  }
}

// 核心路徑：單一交易寫入告警
function insertAlarms(env, candidates, r2Key, batchId, now) {
  return env.DB.batch(candidates.map(function (c) {
    var a = c.alarm;
    return env.DB.prepare(
      'INSERT INTO alarms (id, site_id, raw_text, severity, ts, source, r2_ref, batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(uuid(), a.site_id, a.raw_text, a.severity, a.ts, 'csv_import', r2Key, batchId, now);
  }));
}

export async function handleIngestCsv(request, env) {
  var denied = await guardWrite(request, env, 'POST');
  if (denied) return denied;

  var formData;
  try {
    formData = await request.formData();
  } catch (e) {
    return errorRes('請以 multipart/form-data 上傳檔案', 400);
  }

  var file = formData.get('file');
  if (!file) {
    return errorRes('缺少 file 欄位', 400);
  }

  if (file.size > MAX_FILE_BYTES) {
    return errorRes('檔案超過 2 MB，請分批上傳', 400);
  }

  var text = (await file.text()).replace(/^\uFEFF/, '');
  var rawRows = csvTextToObjects(text);

  if (rawRows.length === 0) {
    return errorRes('CSV 內容為空或格式無法解析', 400);
  }

  // 筆數上限檢查：在正規化與寫入D1之前就擋下，避免浪費運算資源
  if (rawRows.length > MAX_ROWS_PER_IMPORT) {
    return jsonRes({
      ok: false,
      error: 'CSV 筆數超過單批上限',
      row_count: rawRows.length,
      max_rows: MAX_ROWS_PER_IMPORT,
      hint: '請將檔案拆分成每批不超過 ' + MAX_ROWS_PER_IMPORT + ' 筆後分次上傳'
    }, 400);
  }

  var batchId = uuid();
  var warnings = [];
  var r2Key = await backupToR2(env, batchId, text, warnings);
  var parsed = parseRows(rawRows);
  var errors = parsed.errors;
  var candidates = parsed.candidates;
  var now = nowSec();
  var record = function (imported) {
    return tryRecordImportBatch(env, batchId, file.name || 'unknown.csv', imported, errors.length, errors, r2Key, now);
  };

  // 整批100%正規化失敗（連格式都對不上）：多半是CSV欄位名稱問題，給明確提示
  if (parsed.formatValidCount === 0) {
    await record(0);

    var headerHint = '本批 ' + rawRows.length + ' 筆全數正規化失敗，請確認 CSV 欄位名稱是否正確（需包含：站點代碼/site_id、告警類型/description、嚴重度/severity、時間/timestamp）';
    return jsonRes({
      ok: false,
      error: headerHint,
      hint: headerHint,
      batch_id: batchId,
      imported: 0,
      skipped: errors.length,
      errors: errors.slice(0, 5)
    }, 400);
  }

  // 跨批次重複檢查
  var finalCandidates = candidates.length > 0 ? await excludeExisting(env, candidates, errors, warnings) : candidates;

  // 全部都是重複資料（格式都對，但比對後100%是重複），跟「格式錯誤」分開給不同提示
  if (finalCandidates.length === 0) {
    await record(0);

    var dupHint = '本批 ' + rawRows.length + ' 筆比對後全部為重複告警（同批次內或資料庫已有相同紀錄），未新增任何資料';
    return jsonRes({
      ok: true,
      batch_id: batchId,
      imported: 0,
      skipped: errors.length,
      errors: errors.slice(0, 20),
      warnings: warnings.length > 0 ? warnings : undefined,
      hint: dupHint
    });
  }

  try {
    await insertAlarms(env, finalCandidates, r2Key, batchId, now);
  } catch (e) {
    return jsonRes({ ok: false, error: '寫入資料庫失敗，本批未匯入，請稍後重試', batch_id: batchId }, 500);
  }

  // 記錄匯入批次（best-effort）
  var batchRecorded = await record(finalCandidates.length);
  if (!batchRecorded) {
    warnings.push('匯入批次稽核紀錄寫入失敗，不影響本次告警資料，但此批次不會出現在匯入歷史中');
  }

  // 觸發背景關聯分析（best-effort）
  try {
    await env.ALARM_QUEUE.send({ type: 'correlate_batch', batch_id: batchId });
  } catch (e) {
    warnings.push('關聯分析佇列送出失敗，告警已成功匯入，但本批暫不會自動產生 Incident，請至設定頁按「補跑關聯」');
  }

  var response = {
    ok: true,
    batch_id: batchId,
    imported: finalCandidates.length,
    skipped: errors.length,
    errors: errors
  };
  if (warnings.length > 0) {
    response.warnings = warnings;
  }

  return jsonRes(response);
}
