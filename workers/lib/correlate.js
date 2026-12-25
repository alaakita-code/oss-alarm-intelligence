// 時間窗關聯：併入既有事件或建立新事件
import { correlateAlarms, matchRule, isWithinWindow } from '../../rules/rca_engine.js';
import { generateAiSummary } from './ai.js';
import { nowSec } from './http.js';

// 將告警併入同站、未解決、時間窗內的事件。時間窗以事件最早告警為基準，避免無限串接。
async function joinExisting(env, alarm) {
  var res = await env.DB.prepare(
    'SELECT i.id, i.root_cause_rule_id, MIN(a.ts) AS first_ts FROM incidents i JOIN alarms a ON a.incident_id = i.id ' +
    "WHERE i.site_id = ? AND i.status != 'resolved' GROUP BY i.id ORDER BY first_ts DESC"
  ).bind(alarm.site_id).all();
  var target = res.results.filter(function (r) { return isWithinWindow(r.first_ts, alarm.ts); })[0];
  if (!target) return false;

  var stmts = [env.DB.prepare('UPDATE alarms SET incident_id = ? WHERE id = ? AND incident_id IS NULL').bind(target.id, alarm.id)];
  var rule = matchRule(alarm.text);
  var current = await env.DB.prepare(
    'SELECT a.raw_text FROM incidents i JOIN alarms a ON a.id = i.root_cause_alarm_id WHERE i.id = ?'
  ).bind(target.id).first();
  var currentRule = current && matchRule(current.raw_text);
  if (rule && (!currentRule || rule.severity_weight > currentRule.severity_weight)) {
    var summary = await generateAiSummary(env, alarm.site_id, rule.suggestion, [alarm.text]);
    stmts.push(env.DB.prepare(
      'UPDATE incidents SET root_cause_alarm_id = ?, root_cause_rule_id = ?, suggestion = ?, ai_summary = ?, updated_at = ? WHERE id = ?'
    ).bind(alarm.id, rule.id, rule.suggestion, summary, nowSec(), target.id));
  } else {
    stmts.push(env.DB.prepare('UPDATE incidents SET updated_at = ? WHERE id = ?').bind(nowSec(), target.id));
  }
  await env.DB.batch(stmts);
  return true;
}

async function createIncident(env, inc, byId) {
  var incidentId = 'inc-' + inc.alarm_ids[0];
  var texts = inc.alarm_ids.map(function (id) { return byId[id].text; });
  var summary = await generateAiSummary(env, inc.site_id, inc.suggestion, texts);
  var now = nowSec();
  var stmts = [env.DB.prepare(
    'INSERT OR IGNORE INTO incidents (id, site_id, root_cause_alarm_id, root_cause_rule_id, suggestion, ai_summary, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(incidentId, inc.site_id, inc.root_cause_alarm_id, inc.root_cause_rule_id, inc.suggestion, summary, 'open', now, now)];
  inc.alarm_ids.forEach(function (id) {
    stmts.push(env.DB.prepare('UPDATE alarms SET incident_id = ? WHERE id = ? AND incident_id IS NULL').bind(incidentId, id));
  });
  await env.DB.batch(stmts);
}

// rows: 尚未歸屬事件的告警
export async function correlate(env, rows) {
  if (env.CORRELATION_DISABLED === '1') return;
  var rest = [];
  var byId = {};
  for (var i = 0; i < rows.length; i++) {
    var alarm = { id: rows[i].id, site_id: rows[i].site_id, ts: rows[i].ts, text: rows[i].raw_text };
    byId[alarm.id] = alarm;
    if (!(await joinExisting(env, alarm))) rest.push(alarm);
  }
  var incidents = correlateAlarms(rest);
  for (var j = 0; j < incidents.length; j++) await createIncident(env, incidents[j], byId);
}
