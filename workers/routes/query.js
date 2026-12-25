// workers/routes/query.js
// 供前端Dashboard讀取告警與事件列表

import { guardWrite } from '../lib/auth.js';
import { jsonRes, errorRes, nowSec } from '../lib/http.js';

function clampLimit(value, fallback, max) {
  var n = parseInt(value, 10);
  return n > 0 ? Math.min(n, max) : fallback;
}

var SEVERITIES = ['critical', 'major', 'minor', 'warning'];
var STATUSES = ['open', 'acknowledged', 'resolved'];
var INCIDENT_SORTS = { created_desc: 'i.created_at DESC', created_asc: 'i.created_at ASC', updated_desc: 'i.updated_at DESC' };

function clampOffset(value) {
  var n = parseInt(value, 10);
  return n > 0 ? Math.min(n, 10000) : 0;
}

// LIKE 關鍵字：跳脫 % _ \，並限制於 D1 的 50 位元組上限內
function likePattern(text) {
  var out = '';
  for (var ch of String(text || '').trim()) {
    var next = out + (/[\\%_]/.test(ch) ? '\\' + ch : ch);
    if (new TextEncoder().encode(next).length > 48) break;
    out = next;
  }
  return out ? '%' + out + '%' : null;
}

function timeParam(value) {
  var n = parseInt(value, 10);
  return n > 0 ? n : null;
}

// 事件列表：status / severity / site / q / sort / limit / offset；多取一筆判斷 has_more
export async function handleListIncidents(request, env) {
  var url = new URL(request.url);
  var p = url.searchParams;
  var status = p.get('status');
  var severity = p.get('severity');
  var site = p.get('site');
  var like = likePattern(p.get('q'));
  var limit = clampLimit(p.get('limit'), 50, 200);
  var offset = clampOffset(p.get('offset'));
  var order = INCIDENT_SORTS[p.get('sort')] || INCIDENT_SORTS.created_desc;

  if (status && STATUSES.indexOf(status) === -1) return errorRes('status 參數不合法', 400, 'BAD_PARAM');
  if (severity && SEVERITIES.indexOf(severity) === -1) return errorRes('severity 參數不合法', 400, 'BAD_PARAM');

  var where = [];
  var binds = [];
  if (status) { where.push('i.status = ?'); binds.push(status); }
  if (site) { where.push('i.site_id = ?'); binds.push(site); }
  if (severity) { where.push('EXISTS (SELECT 1 FROM alarms x WHERE x.incident_id = i.id AND x.severity = ?)'); binds.push(severity); }
  if (like) {
    where.push("(i.id LIKE ? ESCAPE '\\' OR i.site_id LIKE ? ESCAPE '\\' OR i.suggestion LIKE ? ESCAPE '\\' OR i.ai_summary LIKE ? ESCAPE '\\')");
    binds.push(like, like, like, like);
  }

  var query = 'SELECT i.*, ' +
    '(SELECT COUNT(*) FROM alarms a WHERE a.incident_id = i.id) AS alarm_count, ' +
    '(SELECT r.raw_text FROM alarms r WHERE r.id = i.root_cause_alarm_id) AS root_text, ' +
    "(SELECT MIN(CASE a.severity WHEN 'critical' THEN 1 WHEN 'major' THEN 2 WHEN 'minor' THEN 3 ELSE 4 END) FROM alarms a WHERE a.incident_id = i.id) AS sev_rank " +
    'FROM incidents i' + (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    ' ORDER BY ' + order + ', i.id ASC LIMIT ? OFFSET ?';
  binds.push(limit + 1, offset);

  var stmt = env.DB.prepare(query);
  var result = await stmt.bind.apply(stmt, binds).all();
  var rows = result.results;
  var hasMore = rows.length > limit;
  if (hasMore) rows = rows.slice(0, limit);
  rows.forEach(function (r) {
    r.max_severity = SEVERITIES[(r.sev_rank || 4) - 1];
    delete r.sev_rank;
  });

  return jsonRes({ ok: true, incidents: rows, has_more: hasMore, offset: offset, limit: limit });
}

export async function handleGetIncidentDetail(request, env, incidentId) {
  var incident = await env.DB.prepare('SELECT * FROM incidents WHERE id = ?').bind(incidentId).first();
  if (!incident) {
    return errorRes('找不到該 Incident', 404);
  }

  var alarms = await env.DB.prepare('SELECT * FROM alarms WHERE incident_id = ? ORDER BY ts ASC').bind(incidentId).all();

  var events = await env.DB.prepare('SELECT id, kind, from_status, to_status, text, created_at FROM incident_events WHERE incident_id = ? ORDER BY created_at ASC, id ASC').bind(incidentId).all();

  return jsonRes({ ok: true, incident: incident, alarms: alarms.results, events: events.results });
}

// 對應新增端點 PATCH /api/incidents/:id
// body 範例: { "status": "acknowledged" }
export async function handleUpdateIncidentStatus(request, env, incidentId) {
  var denied = await guardWrite(request, env, 'PATCH');
  if (denied) return denied;

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return errorRes('Body 必須為合法 JSON', 400);
  }

  var allowedStatus = ['open', 'acknowledged', 'resolved'];
  if (allowedStatus.indexOf(body && body.status) === -1) {
    return errorRes('status 必須是 open / acknowledged / resolved 其中之一', 400);
  }

  var existing = await env.DB.prepare('SELECT id, status FROM incidents WHERE id = ?').bind(incidentId).first();
  if (!existing) {
    return errorRes('找不到該 Incident', 404);
  }
  // 選填 expect：呼叫端看到的舊狀態。與目前不符代表他人已變更，回 409 請前端重新載入
  if (body.expect && body.expect !== existing.status) {
    return errorRes('事件狀態已被變更，請重新載入', 409, 'CONFLICT');
  }

  var now = nowSec();
  if (body.status !== existing.status) {
    await env.DB.batch([
      env.DB.prepare('UPDATE incidents SET status = ?, updated_at = ? WHERE id = ?').bind(body.status, now, incidentId),
      env.DB.prepare("INSERT INTO incident_events (id, incident_id, kind, from_status, to_status, created_at) VALUES (?, ?, 'status', ?, ?, ?)")
        .bind(crypto.randomUUID(), incidentId, existing.status, body.status, now)
    ]);
  }

  var updated = await env.DB.prepare('SELECT * FROM incidents WHERE id = ?').bind(incidentId).first();

  return jsonRes({ ok: true, incident: updated });
}

// POST /api/incidents/:id/notes  body: { "text": "…" }（最長 500 字）
export async function handleAddNote(request, env, incidentId) {
  var denied = await guardWrite(request, env, 'POST');
  if (denied) return denied;
  var body;
  try { body = await request.json(); } catch (e) { return errorRes('Body 必須為合法 JSON', 400); }
  var text = String((body && body.text) || '').trim();
  if (!text) return errorRes('備註內容不可為空', 400, 'BAD_PARAM');
  if (text.length > 500) return errorRes('備註最長 500 字', 400, 'BAD_PARAM');
  var existing = await env.DB.prepare('SELECT id FROM incidents WHERE id = ?').bind(incidentId).first();
  if (!existing) return errorRes('找不到該 Incident', 404);
  var now = nowSec();
  var id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO incident_events (id, incident_id, kind, text, created_at) VALUES (?, ?, 'note', ?, ?)").bind(id, incidentId, text, now).run();
  return jsonRes({ ok: true, event: { id: id, kind: 'note', text: text, created_at: now } }, 201);
}

// 匯入歷史：GET /api/imports?limit&offset
export async function handleListImports(request, env) {
  var p = new URL(request.url).searchParams;
  var limit = clampLimit(p.get('limit'), 20, 100);
  var offset = clampOffset(p.get('offset'));
  var res = await env.DB.prepare('SELECT id, filename, imported_count, skipped_count, errors_json, created_at FROM import_batches ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?').bind(limit + 1, offset).all();
  var rows = res.results;
  var hasMore = rows.length > limit;
  if (hasMore) rows = rows.slice(0, limit);
  rows.forEach(function (r) {
    var errs = [];
    try { errs = JSON.parse(r.errors_json || '[]'); } catch (e) { errs = []; }
    r.error_count = errs.length;
    r.errors = errs.slice(0, 20);
    delete r.errors_json;
  });
  return jsonRes({ ok: true, imports: rows, has_more: hasMore, offset: offset, limit: limit });
}

// 背景失敗清單：GET /api/failures?open=1（預設只列未覆核）
export async function handleListFailures(request, env) {
  var p = new URL(request.url).searchParams;
  var limit = clampLimit(p.get('limit'), 50, 200);
  var onlyOpen = p.get('open') !== '0';
  var sql = 'SELECT id, kind, detail, attempts, created_at, resolved_at FROM failures' + (onlyOpen ? ' WHERE resolved_at IS NULL' : '') + ' ORDER BY created_at DESC LIMIT ?';
  var res = await env.DB.prepare(sql).bind(limit).all();
  res.results.forEach(function (r) { r.detail = String(r.detail || '').slice(0, 200); });
  return jsonRes({ ok: true, failures: res.results });
}

// 告警列表：site_id / severity / since / until / q / incident_id / unassigned / limit / offset
export async function handleListAlarms(request, env) {
  var p = new URL(request.url).searchParams;
  var limit = clampLimit(p.get('limit'), 100, 500);
  var offset = clampOffset(p.get('offset'));
  var severity = p.get('severity');
  if (severity && SEVERITIES.indexOf(severity) === -1) return errorRes('severity 參數不合法', 400, 'BAD_PARAM');

  var where = [];
  var binds = [];
  if (p.get('site_id')) { where.push('site_id = ?'); binds.push(p.get('site_id')); }
  if (severity) { where.push('severity = ?'); binds.push(severity); }
  if (p.get('incident_id')) { where.push('incident_id = ?'); binds.push(p.get('incident_id')); }
  if (p.get('unassigned') === '1') where.push('incident_id IS NULL');
  var since = timeParam(p.get('since'));
  var until = timeParam(p.get('until'));
  if (since) { where.push('ts >= ?'); binds.push(since); }
  if (until) { where.push('ts <= ?'); binds.push(until); }
  var like = likePattern(p.get('q'));
  if (like) { where.push("raw_text LIKE ? ESCAPE '\\'"); binds.push(like); }

  var query = 'SELECT * FROM alarms' + (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    ' ORDER BY ts DESC, id ASC LIMIT ? OFFSET ?';
  binds.push(limit + 1, offset);
  var stmt = env.DB.prepare(query);
  var result = await stmt.bind.apply(stmt, binds).all();
  var rows = result.results;
  var hasMore = rows.length > limit;
  if (hasMore) rows = rows.slice(0, limit);

  return jsonRes({ ok: true, alarms: rows, has_more: hasMore, offset: offset, limit: limit });
}

// 全量統計與未處理的背景失敗
export async function handleStats(request, env) {
  var rows = await env.DB.prepare('SELECT status, COUNT(*) AS n FROM incidents GROUP BY status').all();
  var stats = { ok: true, total: 0, open: 0, acknowledged: 0, resolved: 0, failures: [], write_disabled: env.WRITE_DISABLED === '1',
    switches: { write_disabled: env.WRITE_DISABLED === '1', correlation_disabled: env.CORRELATION_DISABLED === '1', ai_disabled: env.AI_DISABLED === '1' } };
  rows.results.forEach(function (r) { stats[r.status] = r.n; stats.total += r.n; });
  // 時間窗統計：只掃描視窗內的告警（走 idx_alarms_ts），hours 預設 24、最多 168
  var hours = clampLimit(new URL(request.url).searchParams.get('hours'), 24, 168);
  var now = nowSec();
  var since = now - hours * 3600;
  stats.window_hours = hours;
  stats.now = now;
  var sev = await env.DB.prepare('SELECT severity, COUNT(*) AS n FROM alarms WHERE ts >= ? GROUP BY severity').bind(since).all();
  stats.severity = { critical: 0, major: 0, minor: 0, warning: 0 };
  sev.results.forEach(function (r) { if (r.severity in stats.severity) stats.severity[r.severity] = r.n; });
  var trend = await env.DB.prepare('SELECT (ts / 3600) AS h, COUNT(*) AS n FROM alarms WHERE ts >= ? GROUP BY h ORDER BY h').bind(since).all();
  stats.trend = trend.results.map(function (r) { return { hour_ts: r.h * 3600, count: r.n }; });
  var top = await env.DB.prepare('SELECT site_id, COUNT(*) AS n FROM alarms WHERE ts >= ? GROUP BY site_id ORDER BY n DESC, site_id ASC LIMIT 5').bind(since).all();
  stats.top_sites = top.results;
  var meta = await env.DB.prepare('SELECT MAX(ts) AS last_ts, (SELECT COUNT(*) FROM alarms WHERE incident_id IS NULL) AS unassigned FROM alarms').first();
  stats.last_alarm_ts = meta ? meta.last_ts : null;
  stats.unassigned = meta ? meta.unassigned : 0;
  try {
    var failed = await env.DB.prepare('SELECT id, kind, attempts, created_at FROM failures WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 20').all();
    stats.failures = failed.results;
  } catch (e) {
    stats.failures_unavailable = true;
  }
  return jsonRes(stats);
}

// 人工覆核後結案失敗紀錄
export async function handleResolveFailures(request, env) {
  var denied = await guardWrite(request, env, 'POST');
  if (denied) return denied;
  await env.DB.prepare('UPDATE failures SET resolved_at = ? WHERE resolved_at IS NULL').bind(nowSec()).run();
  return jsonRes({ ok: true });
}

// 人工補跑尚未關聯的告警
export async function handleCorrelate(request, env) {
  var denied = await guardWrite(request, env, 'POST');
  if (denied) return denied;
  await env.ALARM_QUEUE.send({ type: 'correlate_pending' });
  return jsonRes({ ok: true, accepted: true }, 202);
}
