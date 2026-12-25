// workers/consumer.js
// Queue 訊息分派、webhook 告警寫入、失敗紀錄。
// 可安全重送：告警與事件使用固定 ID，事件建立與告警回填在同一個 D1 batch 交易。

import { normalizeAlarmRow } from './lib/normalize.js';
import { correlate } from './lib/correlate.js';
import { nowSec } from './lib/http.js';

async function processWebhookAlarm(env, payload, alarmId) {
  var normalized = normalizeAlarmRow(payload);
  if (!normalized.ok) throw new Error(normalized.error);
  var a = normalized.alarm;

  // 相同站點、內容、時間視為同一筆
  var existing = await env.DB.prepare('SELECT id FROM alarms WHERE site_id = ? AND raw_text = ? AND ts = ?')
    .bind(a.site_id, a.raw_text, a.ts).first();
  var id = existing ? existing.id : alarmId;
  if (!existing) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO alarms (id, site_id, raw_text, severity, ts, source, r2_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, a.site_id, a.raw_text, a.severity, a.ts, 'webhook', null, nowSec()).run();
  }
  var pending = await env.DB.prepare('SELECT * FROM alarms WHERE id = ? AND incident_id IS NULL').bind(id).all();
  await correlate(env, pending.results);
}

async function handleMessage(env, msg) {
  var body = msg.body;
  if (body.type === 'correlate_batch') {
    var batchRows = await env.DB.prepare('SELECT * FROM alarms WHERE batch_id = ? AND incident_id IS NULL ORDER BY ts')
      .bind(body.batch_id).all();
    await correlate(env, batchRows.results);
  } else if (body.type === 'correlate_pending') {
    var pendingRows = await env.DB.prepare('SELECT * FROM alarms WHERE incident_id IS NULL ORDER BY ts LIMIT 200').all();
    await correlate(env, pendingRows.results);
  } else if (body.type === 'webhook_alarm') {
    await processWebhookAlarm(env, body.payload, body.alarm_id || 'q-' + msg.id);
  } else {
    throw new Error('未知的 Queue 訊息 type: ' + body.type);
  }
}

// 失敗紀錄本身寫入失敗時只記 log，不影響重試
async function recordFailure(env, msg, error) {
  try {
    await env.DB.prepare(
      'INSERT INTO failures (id, kind, detail, created_at) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET attempts = attempts + 1, detail = excluded.detail, resolved_at = NULL'
    ).bind(msg.id, String(msg.body && msg.body.type), String(error).slice(0, 300), nowSec()).run();
  } catch (e) {
    console.error('失敗紀錄寫入失敗: ' + (e.message || String(e)));
  }
}

async function clearFailure(env, msg) {
  try {
    await env.DB.prepare('UPDATE failures SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL').bind(nowSec(), msg.id).run();
  } catch (e) { /* failures 資料表尚未建立 */ }
}

// Queue 批次處理入口，由 src/index.js 的 queue 處理器呼叫
export async function handleQueue(batch, env) {
  for (var i = 0; i < batch.messages.length; i++) {
    var msg = batch.messages[i];
    try {
      await handleMessage(env, msg);
      await clearFailure(env, msg);
      msg.ack();
    } catch (e) {
      console.error('Queue 處理失敗: ' + (e.message || String(e)));
      await recordFailure(env, msg, e.message || e);
      msg.retry();
    }
  }
}
