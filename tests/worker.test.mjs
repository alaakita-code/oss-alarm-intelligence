// 整合測試：真實 SQLite + 實際路由與 consumer。用法: node --test tests/worker.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createD1 } from './helpers/d1.mjs';
import app from '../src/index.js';
import { readFileSync } from 'node:fs';
import { RULES } from '../rules/rca_engine.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const TOKEN = 'unit-test-only';
const T0 = 1784048400;

function setup(extra) {
  const DB = createD1(root);
  const sent = [];
  const env = Object.assign({ DB, INGEST_TOKEN: TOKEN, ALARM_QUEUE: { async send(b) { sent.push(b); } } }, extra);
  const count = (t, w) => DB.raw.prepare('SELECT COUNT(*) n FROM ' + t + (w ? ' WHERE ' + w : '')).get().n;
  async function deliver(body, id) {
    const r = { acked: false, retried: false };
    await app.queue({ messages: [{ id: id || crypto.randomUUID(), body, ack() { r.acked = true; }, retry() { r.retried = true; } }] }, env);
    return r;
  }
  async function call(method, path, body, token) {
    const headers = {};
    if (token) headers['X-Ingest-Token'] = token;
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    const res = await app.fetch(new Request('https://x.test' + path, { method, headers, body }), env);
    return { status: res.status, data: await res.json() };
  }
  const csv = (text) => { const f = new FormData(); f.append('file', new Blob([text]), 'a.csv'); return f; };
  return { env, DB, sent, count, deliver, call, csv };
}
const hook = (text, ts, site) => ({ type: 'webhook_alarm', payload: { site_id: site || 'S1', description: text, timestamp: String(ts) } });
const CSV = 'site_id,description,severity,timestamp\nS1,傳輸中斷,critical,' + T0 + '\n';

test('同站時間窗內的 webhook 併入同一事件', async () => {
  const s = setup();
  await s.deliver(hook('小區離線', T0));
  await s.deliver(hook('傳輸中斷', T0 + 60));
  assert.equal(s.count('incidents'), 1);
  assert.equal(s.DB.raw.prepare('SELECT root_cause_rule_id r FROM incidents').get().r, 'R-TX-001');
});
test('時間窗外或已解決的事件不併入', async () => {
  const s = setup();
  await s.deliver(hook('傳輸中斷', T0));
  await s.deliver(hook('小區離線', T0 + 901));
  assert.equal(s.count('incidents'), 2);
  s.DB.raw.exec("UPDATE incidents SET status='resolved'");
  await s.deliver(hook('板卡異常', T0 + 902));
  assert.equal(s.count('incidents'), 3);
});
test('重送同一訊息不重複建立資料', async () => {
  const s = setup();
  const body = hook('傳輸中斷', T0);
  await s.deliver(body, 'm1');
  await s.deliver(body, 'm1');
  assert.equal(s.count('alarms'), 1);
  assert.equal(s.count('incidents'), 1);
});
test('寫入失敗不留半套資料，重試後恢復並留下失敗紀錄', async () => {
  const s = setup();
  const real = s.DB.batch;
  s.DB.batch = async () => { throw new Error('D1 down'); };
  const r = await s.deliver(hook('傳輸中斷', T0), 'm1');
  assert.equal(r.retried, true);
  assert.equal(s.count('incidents'), 0);
  assert.equal(s.count('failures'), 1);
  s.DB.batch = real;
  await s.deliver(hook('傳輸中斷', T0), 'm1');
  assert.equal(s.count('alarms'), 1);
  assert.equal(s.count('incidents'), 1);
  assert.equal(s.count('failures', 'resolved_at IS NULL'), 0);
});
test('寫入端點需要 Token；未設定 Token 一律拒絕', async () => {
  const s = setup();
  assert.equal((await s.call('POST', '/api/alarms/import', s.csv(CSV))).status, 401);
  assert.equal((await s.call('PATCH', '/api/incidents/abc', { status: 'resolved' }, 'wrong')).status, 401);
  assert.equal((await s.call('POST', '/api/alarms/webhook', hook('x', T0).payload)).status, 401);
  assert.equal((await s.call('POST', '/api/correlate')).status, 401);
  const open = setup({ INGEST_TOKEN: undefined });
  assert.equal((await open.call('POST', '/api/alarms/webhook', hook('x', T0).payload)).status, 503);
  assert.equal(s.count('alarms'), 0);
});
test('WRITE_DISABLED 停用所有寫入，查詢照常', async () => {
  const s = setup({ WRITE_DISABLED: '1' });
  assert.equal((await s.call('POST', '/api/alarms/import', s.csv(CSV), TOKEN)).status, 503);
  assert.equal((await s.call('GET', '/api/incidents', null, TOKEN)).status, 200);
});
test('CORRELATION_DISABLED 停止自動關聯，可事後人工補跑', async () => {
  const s = setup({ CORRELATION_DISABLED: '1' });
  await s.deliver(hook('傳輸中斷', T0));
  assert.equal(s.count('alarms'), 1);
  assert.equal(s.count('incidents'), 0);
  delete s.env.CORRELATION_DISABLED;
  assert.equal((await s.call('POST', '/api/correlate', null, TOKEN)).status, 202);
  await s.deliver(s.sent.pop());
  assert.equal(s.count('incidents'), 1);
});
test('未啟用 R2 時仍寫入匯入稽核紀錄', async () => {
  const s = setup();
  const r = await s.call('POST', '/api/alarms/import', s.csv(CSV), TOKEN);
  assert.equal(r.data.imported, 1);
  assert.equal(r.data.warnings, undefined);
  assert.equal(s.count('import_batches'), 1);
});
test('Excel 匯出的 BOM 檔頭可匯入', async () => {
  const s = setup();
  assert.equal((await s.call('POST', '/api/alarms/import', s.csv('﻿' + CSV), TOKEN)).data.imported, 1);
});
test('超過 100 個站點時重複比對的 SQL 參數不超過 D1 上限', async () => {
  const s = setup();
  const real = s.DB.prepare;
  let max = 0;
  s.DB.prepare = (sql) => { max = Math.max(max, (sql.match(/\?/g) || []).length); return real(sql); };
  const rows = Array.from({ length: 150 }, (_, i) => 'P' + i + ',x,minor,' + T0).join('\n');
  await s.call('POST', '/api/alarms/import', s.csv('site_id,description,severity,timestamp\n' + rows), TOKEN);
  assert.ok(max <= 100, 'params=' + max);
});
test('統計值涵蓋全部事件，不受清單筆數限制', async () => {
  const s = setup();
  for (let i = 0; i < 8; i++) await s.deliver(hook('傳輸中斷', T0, 'S' + i));
  const r = await s.call('GET', '/api/stats', null, TOKEN);
  assert.equal(r.data.total, 8);
  assert.equal(r.data.open, 8);
});
test('不合法的 limit 不造成 500', async () => {
  const s = setup();
  assert.equal((await s.call('GET', '/api/incidents?limit=abc', null, TOKEN)).status, 200);
  assert.equal((await s.call('GET', '/api/alarms?limit=-1', null, TOKEN)).status, 200);
});

test('同一個 Worker 匯出 fetch 與 queue；/api/health 在沒有 AI 繫結時仍為健康', async () => {
  const t = setup();
  assert.equal(typeof app.fetch, 'function');
  assert.equal(typeof app.queue, 'function');
  const r = await t.call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.checks.ai, false);
});

test('讀取 API 需要 Token：無 Token 401、錯誤 Token 401、伺服器未設定 503；health 維持公開', async () => {
  const s = setup();
  for (const path of ['/api/incidents', '/api/alarms', '/api/stats', '/api/incidents/abc']) {
    const r = await s.call('GET', path);
    assert.equal(r.status, 401, path);
    assert.equal(r.data.code, 'UNAUTHORIZED');
    assert.equal((await s.call('GET', path, null, 'wrong')).status, 401, path);
  }
  assert.equal((await s.call('GET', '/api/health')).status, 200);
  const open = setup({ INGEST_TOKEN: undefined });
  const r = await open.call('GET', '/api/stats');
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'NOT_CONFIGURED');
});

test('/api/stats 回報停用開關；WRITE_DISABLED 的寫入回應帶錯誤碼', async () => {
  const s = setup({ WRITE_DISABLED: '1', AI_DISABLED: '1' });
  const st = (await s.call('GET', '/api/stats', null, TOKEN)).data;
  assert.deepEqual(st.switches, { write_disabled: true, correlation_disabled: false, ai_disabled: true });
  assert.equal((await s.call('POST', '/api/correlate', null, TOKEN)).data.code, 'WRITE_DISABLED');
});

test('D1 免費額度用盡時回 503 與 QUOTA_D1，不洩漏內部訊息', async () => {
  const s = setup();
  s.env.DB = { prepare() { throw new Error("Your account has exceeded D1's free tier daily row read limit. Upgrade"); } };
  const r = await s.call('GET', '/api/incidents', null, TOKEN);
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'QUOTA_D1');
  assert.ok(!/Upgrade/.test(r.data.error));
});

test('migrations/0004 建立列表與時間範圍索引，且排序查詢使用索引', async () => {
  const s = setup();
  const idx = s.DB.raw.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);
  for (const n of ['idx_incidents_created', 'idx_incidents_status_created', 'idx_alarms_ts']) assert.ok(idx.includes(n), n);
  const plan = s.DB.raw.prepare('EXPLAIN QUERY PLAN SELECT * FROM incidents ORDER BY created_at DESC LIMIT 50').all().map((r) => r.detail).join(' ');
  assert.match(plan, /idx_incidents_created/);
});

// ---- 步驟 1：查詢 API 擴充 ----
function seedQuery(s) {
  const now = Math.floor(Date.now() / 1000);
  const ai = s.DB.raw.prepare('INSERT INTO alarms (id, site_id, raw_text, severity, ts, source, incident_id, created_at) VALUES (?,?,?,?,?,?,?,?)');
  const ii = s.DB.raw.prepare('INSERT INTO incidents (id, site_id, suggestion, status, created_at, updated_at) VALUES (?,?,?,?,?,?)');
  ii.run('inc-1', 'S1', '檢查傳輸 100%_link', 'open', now - 300, now - 300);
  ii.run('inc-2', 'S2', '重啟基頻', 'resolved', now - 200, now - 100);
  ii.run('inc-3', 'S1', '檢查電源', 'acknowledged', now - 100, now - 50);
  ai.run('a1', 'S1', 'link down', 'critical', now - 310, 'csv_import', 'inc-1', now);
  ai.run('a2', 'S1', 'link flap', 'minor', now - 305, 'csv_import', 'inc-1', now);
  ai.run('a3', 'S2', 'cell down', 'major', now - 210, 'webhook', 'inc-2', now);
  ai.run('a4', 'S1', 'power low', 'warning', now - 110, 'webhook', 'inc-3', now);
  ai.run('a5', 'S3', 'orphan', 'minor', now - 20, 'webhook', null, now);
  ai.run('a6', 'S9', 'old alarm', 'critical', now - 10 * 86400, 'csv_import', null, now);
  return now;
}

test('事件列表：篩選、搜尋、排序、分頁與彙總欄位', async () => {
  const s = setup(); seedQuery(s);
  const get = async (q) => (await s.call('GET', '/api/incidents' + q, null, TOKEN)).data;
  assert.deepEqual((await get('')).incidents.map((i) => i.id), ['inc-3', 'inc-2', 'inc-1']);
  assert.deepEqual((await get('?sort=created_asc')).incidents.map((i) => i.id), ['inc-1', 'inc-2', 'inc-3']);
  assert.deepEqual((await get('?site=S1')).incidents.map((i) => i.id), ['inc-3', 'inc-1']);
  assert.deepEqual((await get('?status=resolved')).incidents.map((i) => i.id), ['inc-2']);
  assert.deepEqual((await get('?severity=major')).incidents.map((i) => i.id), ['inc-2']);
  assert.deepEqual((await get('?q=電源')).incidents.map((i) => i.id), ['inc-3']);
  const one = (await get('?q=inc-1')).incidents[0];
  assert.equal(one.alarm_count, 2);
  assert.equal(one.max_severity, 'critical');
  // 萬用字元要被當成一般字元：100%_ 只命中 inc-1，單獨的 % 不會命中全部
  assert.deepEqual((await get('?q=' + encodeURIComponent('100%_'))).incidents.map((i) => i.id), ['inc-1']);
  assert.equal((await get('?q=' + encodeURIComponent('%'))).incidents.length, 1);
  const p1 = await get('?limit=2');
  assert.equal(p1.incidents.length, 2); assert.equal(p1.has_more, true);
  const p2 = await get('?limit=2&offset=2');
  assert.deepEqual(p2.incidents.map((i) => i.id), ['inc-1']); assert.equal(p2.has_more, false);
  const bad = await s.call('GET', '/api/incidents?status=nope', null, TOKEN);
  assert.equal(bad.status, 400); assert.equal(bad.data.code, 'BAD_PARAM');
});

test('告警列表：嚴重度、時間範圍、關鍵字、未歸類與分頁', async () => {
  const s = setup(); const now = seedQuery(s);
  const get = async (q) => (await s.call('GET', '/api/alarms' + q, null, TOKEN)).data;
  assert.equal((await get('')).alarms.length, 6);
  assert.deepEqual((await get('?severity=critical')).alarms.map((a) => a.id), ['a1', 'a6']);
  assert.deepEqual((await get('?unassigned=1')).alarms.map((a) => a.id), ['a5', 'a6']);
  assert.deepEqual((await get('?incident_id=inc-1')).alarms.map((a) => a.id), ['a2', 'a1']);
  assert.deepEqual((await get('?since=' + (now - 3600))).alarms.map((a) => a.id), ['a5', 'a4', 'a3', 'a2', 'a1']);
  assert.deepEqual((await get('?until=' + (now - 86400))).alarms.map((a) => a.id), ['a6']);
  assert.deepEqual((await get('?q=link')).alarms.map((a) => a.id), ['a2', 'a1']);
  const p = await get('?limit=4');
  assert.equal(p.alarms.length, 4); assert.equal(p.has_more, true);
  assert.equal((await get('?limit=4&offset=4')).has_more, false);
  assert.equal((await s.call('GET', '/api/alarms?severity=x', null, TOKEN)).status, 400);
});

test('統計：嚴重度分布、24 小時趨勢、站點排行、未歸類與最後告警時間', async () => {
  const s = setup(); const now = seedQuery(s);
  const st = (await s.call('GET', '/api/stats', null, TOKEN)).data;
  assert.equal(st.window_hours, 24);
  assert.deepEqual(st.severity, { critical: 1, major: 1, minor: 2, warning: 1 });
  assert.equal(st.trend.reduce((a, t) => a + t.count, 0), 5);
  assert.deepEqual(st.top_sites[0], { site_id: 'S1', n: 3 });
  assert.equal(st.unassigned, 2);
  assert.equal(st.last_alarm_ts, now - 20);
  assert.equal(st.total, 3); assert.equal(st.open, 1);
  const wide = (await s.call('GET', '/api/stats?hours=168', null, TOKEN)).data;
  assert.equal(wide.window_hours, 168);
  const empty = (await setup().call('GET', '/api/stats', null, TOKEN)).data;
  assert.equal(empty.last_alarm_ts, null); assert.equal(empty.trend.length, 0);
});

test('查詢走索引：告警時間範圍、站點排序與事件類別', async () => {
  const s = setup();
  const plan = (q) => s.DB.raw.prepare('EXPLAIN QUERY PLAN ' + q).all().map((r) => r.detail).join(' | ');
  assert.match(plan('SELECT * FROM alarms WHERE ts >= 1 ORDER BY ts DESC LIMIT 10'), /idx_alarms_ts/);
  assert.match(plan("SELECT * FROM incidents WHERE status='open' ORDER BY created_at DESC LIMIT 10"), /idx_incidents_status_created|idx_incidents_created/);
});

// ---- 步驟 2、3：匯入歷史、失敗清單、備註與狀態歷程 ----
test('匯入歷史：匯入後可由 /api/imports 查到，錯誤數與前 20 筆錯誤', async () => {
  const s = setup();
  await s.call('POST', '/api/alarms/import', s.csv(CSV + 'S1,,bad,not-a-time\n'), TOKEN);
  const r = (await s.call('GET', '/api/imports', null, TOKEN)).data;
  assert.equal(r.imports.length, 1);
  assert.equal(r.imports[0].imported_count, 1);
  assert.ok(r.imports[0].error_count >= 1);
  assert.ok(Array.isArray(r.imports[0].errors));
  assert.equal(r.imports[0].errors_json, undefined);
  assert.equal((await s.call('GET', '/api/imports')).status, 401);
});

test('失敗清單：預設只列未覆核；覆核後 open=0 才看得到；detail 截斷', async () => {
  const s = setup();
  s.DB.raw.prepare('INSERT INTO failures (id, kind, detail, attempts, created_at) VALUES (?,?,?,?,?)').run('f1', 'queue', 'x'.repeat(500), 3, T0);
  const open = (await s.call('GET', '/api/failures', null, TOKEN)).data.failures;
  assert.equal(open.length, 1); assert.equal(open[0].detail.length, 200);
  await s.call('POST', '/api/failures/resolve', null, TOKEN);
  assert.equal((await s.call('GET', '/api/failures', null, TOKEN)).data.failures.length, 0);
  assert.equal((await s.call('GET', '/api/failures?open=0', null, TOKEN)).data.failures.length, 1);
});

test('狀態變更寫入歷程；expect 與目前不符回 409；相同狀態不新增歷程', async () => {
  const s = setup(); seedQuery(s);
  const patch = (body) => s.call('PATCH', '/api/incidents/inc-1', body, TOKEN);
  assert.equal((await patch({ status: 'acknowledged', expect: 'resolved' })).status, 409);
  assert.equal((await patch({ status: 'acknowledged', expect: 'open' })).status, 200);
  assert.equal((await patch({ status: 'acknowledged' })).status, 200);
  const d = (await s.call('GET', '/api/incidents/inc-1', null, TOKEN)).data;
  assert.equal(d.incident.status, 'acknowledged');
  assert.equal(d.events.length, 1);
  assert.deepEqual([d.events[0].kind, d.events[0].from_status, d.events[0].to_status], ['status', 'open', 'acknowledged']);
});

test('備註：需 Token、不可空白、最長 500、事件不存在 404；寫入後出現在詳情', async () => {
  const s = setup(); seedQuery(s);
  const note = (id, text, tok) => s.call('POST', '/api/incidents/' + id + '/notes', { text }, tok);
  assert.equal((await note('inc-1', 'a')).status, 401);
  assert.equal((await note('inc-1', '   ', TOKEN)).status, 400);
  assert.equal((await note('inc-1', 'x'.repeat(501), TOKEN)).status, 400);
  assert.equal((await note('nope', 'a', TOKEN)).status, 404);
  assert.equal((await note('inc-1', '已通知傳輸組', TOKEN)).status, 201);
  const d = (await s.call('GET', '/api/incidents/inc-1', null, TOKEN)).data;
  assert.deepEqual([d.events[0].kind, d.events[0].text], ['note', '已通知傳輸組']);
  s.env.WRITE_DISABLED = '1';
  assert.equal((await note('inc-1', 'b', TOKEN)).data.code, 'WRITE_DISABLED');
});

test('事件列表附根因告警描述 root_text', async () => {
  const s = setup(); const now = Math.floor(Date.now() / 1000);
  s.DB.raw.prepare('INSERT INTO alarms (id, site_id, raw_text, severity, ts, source, incident_id, created_at) VALUES (?,?,?,?,?,?,?,?)').run('r1', 'S1', '傳輸中斷', 'critical', now, 'webhook', 'inc-r', now);
  s.DB.raw.prepare('INSERT INTO incidents (id, site_id, root_cause_alarm_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?)').run('inc-r', 'S1', 'r1', 'open', now, now);
  const r = (await s.call('GET', '/api/incidents', null, TOKEN)).data.incidents[0];
  assert.equal(r.root_text, '傳輸中斷');
});

test('介面顯示的規則權重與規則引擎一致', () => {
  const html = readFileSync(root + '/dist/index.html', 'utf8');
  const table = html.match(/var RULE_W = \{([^}]*)\}/)[1];
  const shown = Object.fromEntries([...table.matchAll(/'([^']+)': (\d+)/g)].map((m) => [m[1], Number(m[2])]));
  const demo = JSON.parse(readFileSync(root + '/dist/demo-data.js', 'utf8').match(/var DEMO = (.*);/)[1]);
  const engine = Object.fromEntries(RULES.filter((r) => r.enabled && r.id !== 'R-DEFAULT').map((r) => [r.id, r.severity_weight]));
  assert.deepEqual(shown, engine);
  for (const i of demo.incidents) assert.equal(i.weight, RULES.find((r) => r.id === i.rule).severity_weight, i.id);
});

test('匯入 500 筆：全部歸類，且每次執行的 D1 查詢不超過 50 次', async () => {
  const s = setup();
  let n = 0;
  let max = 0;
  const real = s.DB.prepare;
  s.DB.prepare = (sql) => { n += 1; max = Math.max(max, n); return real(sql); };
  const rows = Array.from({ length: 500 }, (_, i) => 'P' + (i % 120) + ',' + ['小區離線', '傳輸中斷', '電力異常'][i % 3] + ',major,' + (T0 + i * 40)).join('\n');
  const r = await s.call('POST', '/api/alarms/import', s.csv('site_id,description,severity,timestamp\n' + rows), TOKEN);
  assert.equal(r.data.imported, 500);
  let rounds = 0;
  while (s.sent.length) { n = 0; rounds += 1; assert.equal((await s.deliver(s.sent.shift())).retried, false); assert.ok(rounds < 50); }
  assert.ok(max <= 50, 'queries=' + max);
  assert.equal(s.count('alarms', 'incident_id IS NULL'), 0);
});
test('分批處理的歸類結果與一次處理相同', async () => {
  const { correlateAlarms } = await import('../rules/rca_engine.js');
  const s = setup();
  const list = Array.from({ length: 130 }, (_, i) => ({ site_id: 'Q' + (i % 4), text: ['小區離線', '市電中斷', '其他', '傳輸中斷'][(i * 7) % 4], ts: T0 + i * 55 }));
  await s.call('POST', '/api/alarms/import', s.csv('site_id,description,severity,timestamp\n' + list.map((a) => a.site_id + ',' + a.text + ',major,' + a.ts).join('\n')), TOKEN);
  while (s.sent.length) await s.deliver(s.sent.shift());
  const got = s.DB.raw.prepare('SELECT i.site_id s, MIN(a.ts) t, COUNT(*) n, i.root_cause_rule_id r FROM incidents i JOIN alarms a ON a.incident_id = i.id GROUP BY i.id ORDER BY s, t').all().map((x) => ({ ...x }));
  const byId = Object.fromEntries(list.map((a, i) => [i, a]));
  const want = correlateAlarms(list.map((a, i) => ({ ...a, id: String(i) }))).map((x) => ({ s: x.site_id, t: Math.min(...x.alarm_ids.map((k) => byId[k].ts)), n: x.alarm_ids.length, r: x.root_cause_rule_id })).sort((a, b) => a.s.localeCompare(b.s) || a.t - b.t);
  assert.deepEqual(got, want);
});
test('中文關鍵字超過 D1 的 LIKE 長度上限時自動截短', async () => {
  const s = setup();
  let pattern = '';
  const real = s.DB.prepare;
  s.DB.prepare = (sql) => { const st = real(sql); const bind = st.bind; st.bind = (...a) => { pattern = a.find((x) => /^%/.test(x)) || pattern; return bind(...a); }; return st; };
  assert.equal((await s.call('GET', '/api/alarms?q=' + encodeURIComponent('傳輸中斷'.repeat(16)), null, TOKEN)).status, 200);
  assert.ok(Buffer.byteLength(pattern) <= 50 && pattern.length > 10);
});

test('示範資料與後端歸類結果一致，且每種狀況至少兩筆事件', async () => {
  const demo = JSON.parse(readFileSync(root + '/dist/demo-data.js', 'utf8').match(/var DEMO = (.*);/)[1]);
  const s = setup();
  const r = await s.call('POST', '/api/alarms/import', s.csv(readFileSync(root + '/docs/samples/demo-alarms.csv', 'utf8')), TOKEN);
  assert.equal(r.data.imported, demo.alarms.length);
  while (s.sent.length) await s.deliver(s.sent.shift());
  const got = s.DB.raw.prepare('SELECT i.site_id s, COUNT(*) n, i.root_cause_rule_id r, MIN(a.ts) t FROM incidents i JOIN alarms a ON a.incident_id = i.id GROUP BY i.id ORDER BY t, s').all().map((x) => [x.s, x.n, x.r]);
  assert.deepEqual(got, demo.incidents.slice().sort((a, b) => a.at - b.at || a.site.localeCompare(b.site)).map((i) => [i.site, i.alarms.length, i.rule]));
  for (const sc of demo.scenarios) assert.ok(demo.incidents.filter((i) => i.sc === sc.id).length >= 2, sc.id);
});
test('AI 摘要改用台灣電信用語，失敗時採用規則建議', async () => {
  const summary = async (run) => {
    const s = setup({ AI: { run } });
    await s.deliver(hook('傳輸中斷', T0));
    return s.DB.raw.prepare('SELECT ai_summary a, suggestion g FROM incidents').get();
  };
  assert.equal((await summary(async () => ({ response: ' 基站傳輸中斷 ' }))).a, '基地台傳輸中斷');
  const failed = await summary(async () => { throw new Error('quota'); });
  assert.equal(failed.a, failed.g);
});
test('AI 摘要含停機、斷電或重新啟動類建議時，改用規則建議', async () => {
  const summary = async (response) => {
    const s = setup({ AI: { run: async () => ({ response }) } });
    await s.deliver(hook('Power Supply Failure', T0));
    return s.DB.raw.prepare('SELECT ai_summary a, suggestion g FROM incidents').get();
  };
  for (const text of ['1. 立即停止所有電信設備的運作。', '關閉電源供應器 PDU01 的主電源。', '維修後重新啟動電信設備。']) {
    const r = await summary(text);
    assert.equal(r.a, r.g, text);
  }
  for (const text of ['傳輸中斷，請檢查市電與電池備援。', '請勿關閉設備電源，先確認市電。', '基地台服務中斷，請確認供電狀態。']) assert.equal((await summary(text)).a, text);
});
test('停機類建議的判斷式在前後端一致', () => {
  const body = (path) => readFileSync(root + path, 'utf8').match(/function isDisruptive\(text\) \{[\s\S]*?\n\}/)[0];
  assert.equal(body('dist/index.html'), body('workers/lib/ai.js'));
});
test('讀取端點不因更換 HTTP 方法而略過 Token 檢查', async () => {
  const s = setup();
  await s.deliver(hook('傳輸中斷', T0));
  const id = s.DB.raw.prepare('SELECT id FROM incidents').get().id;
  for (const path of ['/api/incidents', '/api/incidents/' + id, '/api/alarms', '/api/stats', '/api/imports', '/api/failures']) {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'GET']) {
      const res = await app.fetch(new Request('https://x.test' + path, { method }), s.env);
      assert.ok(res.status === 401 || res.status === 405, method + ' ' + path + ' ' + res.status);
      assert.ok(!(await res.text()).includes(id), method + ' ' + path);
    }
    assert.equal((await s.call('GET', path, null, TOKEN)).status, 200, path);
  }
});
