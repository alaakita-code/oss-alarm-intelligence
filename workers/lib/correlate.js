// 時間窗關聯：併入既有事件或建立新事件。
// D1 免費方案每次執行最多 50 次查詢，因此以 JSON 參數整批讀寫，查詢次數不隨告警筆數增加。
import { correlateAlarms, matchRule, isWithinWindow } from '../../rules/rca_engine.js';
import { generateAiSummary } from './ai.js';
import { nowSec } from './http.js';

// 單次處理上限；其餘由呼叫端送出下一則訊息接續處理
export const CORRELATE_CHUNK = 40;

const CANDIDATES_SQL =
  'SELECT i.id, i.site_id, i.root_cause_alarm_id, MIN(a.ts) AS first_ts, ' +
  '(SELECT r.raw_text FROM alarms r WHERE r.id = i.root_cause_alarm_id) AS root_text ' +
  'FROM incidents i JOIN alarms a ON a.incident_id = i.id ' +
  "WHERE i.site_id IN (SELECT value FROM json_each(?)) AND i.status != 'resolved' GROUP BY i.id ORDER BY first_ts DESC";

const LINK_SQL =
  "UPDATE alarms SET incident_id = m.incident FROM (SELECT json_extract(value, '$[0]') AS alarm, json_extract(value, '$[1]') AS incident FROM json_each(?)) AS m " +
  'WHERE alarms.id = m.alarm AND alarms.incident_id IS NULL';

const TOUCH_SQL = 'UPDATE incidents SET updated_at = ? WHERE id IN (SELECT value FROM json_each(?))';

const field = (name) => "json_extract(value, '$." + name + "')";

const ROOT_SQL =
  'UPDATE incidents SET root_cause_alarm_id = m.alarm, root_cause_rule_id = m.rule, suggestion = m.suggestion, ai_summary = m.summary ' +
  'FROM (SELECT ' + ['id', 'alarm', 'rule', 'suggestion', 'summary'].map((n) => field(n) + ' AS ' + n).join(', ') + ' FROM json_each(?)) AS m WHERE incidents.id = m.id';

const INSERT_SQL =
  'INSERT OR IGNORE INTO incidents (id, site_id, root_cause_alarm_id, root_cause_rule_id, suggestion, ai_summary, status, created_at, updated_at) ' +
  'SELECT ' + ['id', 'site', 'alarm', 'rule', 'suggestion', 'summary'].map(field).join(', ') + ", 'open', ?, ? FROM json_each(?)";

// 時間窗以事件最早告警為基準，避免無限串接
function planJoins(alarms, candidates) {
  const links = [];
  const rest = [];
  const roots = new Map();
  for (const alarm of alarms) {
    const target = candidates.find((c) => c.site_id === alarm.site_id && isWithinWindow(c.first_ts, alarm.ts));
    if (!target) { rest.push(alarm); continue; }
    links.push([alarm.id, target.id]);
    const rule = matchRule(alarm.text);
    const current = target.root_text ? matchRule(target.root_text) : null;
    if (rule && (!current || rule.severity_weight > current.severity_weight)) {
      target.root_text = alarm.text;
      roots.set(target.id, { id: target.id, site: alarm.site_id, alarm: alarm.id, rule: rule.id, suggestion: rule.suggestion, texts: [alarm.text] });
    }
  }
  return { links, rest, roots: [...roots.values()] };
}

async function withSummary(env, item) {
  const { texts, ...data } = item;
  return { ...data, summary: await generateAiSummary(env, item.site, item.suggestion, texts) };
}

// rows: 尚未歸屬事件的告警，筆數不超過 CORRELATE_CHUNK
export async function correlate(env, rows) {
  if (env.CORRELATION_DISABLED === '1' || !rows.length) return;
  const alarms = rows.map((r) => ({ id: r.id, site_id: r.site_id, ts: r.ts, text: r.raw_text }));
  const byId = new Map(alarms.map((a) => [a.id, a]));
  const sites = JSON.stringify([...new Set(alarms.map((a) => a.site_id))]);
  const candidates = (await env.DB.prepare(CANDIDATES_SQL).bind(sites).all()).results;

  const plan = planJoins(alarms, candidates);
  const touched = [...new Set(plan.links.map((l) => l[1]))];
  const created = correlateAlarms(plan.rest).map((inc) => {
    const id = 'inc-' + inc.alarm_ids[0];
    inc.alarm_ids.forEach((a) => plan.links.push([a, id]));
    return { id, site: inc.site_id, alarm: inc.root_cause_alarm_id, rule: inc.root_cause_rule_id, suggestion: inc.suggestion, texts: inc.alarm_ids.map((a) => byId.get(a).text) };
  });

  const [roots, inserts] = await Promise.all([plan.roots, created].map((list) => Promise.all(list.map((x) => withSummary(env, x)))));
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare(INSERT_SQL).bind(now, now, JSON.stringify(inserts)),
    env.DB.prepare(ROOT_SQL).bind(JSON.stringify(roots)),
    env.DB.prepare(TOUCH_SQL).bind(now, JSON.stringify(touched)),
    env.DB.prepare(LINK_SQL).bind(JSON.stringify(plan.links))
  ]);
}
