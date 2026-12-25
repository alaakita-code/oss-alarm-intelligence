// 產生示範資料：合成告警經由正式規則引擎歸類，輸出介面資料與同內容的 CSV。
// 用法：node scripts/build_demo.mjs　調整 FILL 可改變一般事件數量。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { correlateAlarms, matchRule } from '../rules/rca_engine.js';

const FILL = 41;
const CSV_BASE = Date.UTC(2026, 11, 26, 0, 0, 0) / 1000; // 台灣時間 2026-12-26 08:00
const root = fileURLToPath(new URL('..', import.meta.url));

let seed = 20261226;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (list) => list[Math.floor(rnd() * list.length)];

const SITES = [
  'TPE-A03', 'TPE-B07', 'TPE-C01', 'NTP-A12', 'NTP-D05', 'TYN-A08', 'TYN-C14', 'HSC-B02',
  'TXG-A21', 'TXG-B05', 'TXG-C11', 'CHA-A02', 'CHA-B06', 'NTC-A01', 'YUN-A04', 'YUN-B09',
  'TNN-A06', 'TNN-B03', 'CYI-A07', 'KHH-A10', 'KHH-B09', 'KHH-C03', 'PIF-A02', 'PIF-B08'
];
const SEV = {
  傳輸中斷: 'critical', 傳輸異常: 'major', 市電中斷: 'critical', 電力異常: 'major', 硬體故障: 'major', 板卡異常: 'major',
  小區離線: 'major', 機房溫度過高: 'minor', 時鐘同步異常: 'minor', 門禁未關閉: 'warning', 電池電壓偏低: 'warning'
};
const MIN = 60, HOUR = 3600, DAY = 86400;

const raw = []; // [站點, 描述, 相對秒數, 狀況編號]
const add = (site, text, at, sc = '') => raw.push([site, text, at, sc]);

// 狀況一：同區 6 站在 4 分鐘內相繼傳輸中斷
['TPE-A03', 'TPE-B07', 'TPE-C01', 'NTP-A12', 'NTP-D05', 'TYN-A08'].forEach((site, i) => {
  const t = -52 * MIN + i * 40;
  add(site, '傳輸中斷', t, 'area');
  add(site, '小區離線', t + 55, 'area');
  add(site, '小區離線', t + 80, 'area');
});
// 狀況二：同一站反覆告警，每次間隔 50 分鐘
for (let k = 0; k < 6; k++) add('TXG-B05', '小區離線', -26 * HOUR + k * 50 * MIN, 'flap');
// 狀況三：影響先出現，根因較晚才告警
add('KHH-B09', '小區離線', -3 * HOUR, 'late'); add('KHH-B09', '小區離線', -3 * HOUR + 90, 'late'); add('KHH-B09', '市電中斷', -3 * HOUR + 7 * MIN, 'late');
add('CHA-A02', '小區離線', -30 * HOUR, 'late'); add('CHA-A02', '傳輸中斷', -30 * HOUR + 5 * MIN, 'late');
// 狀況四：剛好 15 分鐘併入，多 1 秒另立事件
add('TNN-A06', '傳輸中斷', -5 * HOUR, 'edge'); add('TNN-A06', '小區離線', -5 * HOUR + 900, 'edge'); add('TNN-A06', '小區離線', -5 * HOUR + 901, 'edge');
// 狀況五：沒有對應規則
add('YUN-A04', '時鐘同步異常', -7 * HOUR, 'none'); add('YUN-A04', '時鐘同步異常', -7 * HOUR + 4 * MIN, 'none');
add('PIF-A02', '門禁未關閉', -9 * HOUR, 'none'); add('HSC-B02', '機房溫度過高', -28 * HOUR, 'none');
// 狀況六：同一故障、不同輕重
add('KHH-A10', '市電中斷', -11 * HOUR, 'multi'); add('KHH-A10', '電池電壓偏低', -11 * HOUR + 3 * MIN, 'multi'); add('KHH-A10', '小區離線', -11 * HOUR + 6 * MIN, 'multi'); add('KHH-A10', '傳輸異常', -11 * HOUR + 7 * MIN, 'multi'); add('KHH-A10', '小區離線', -11 * HOUR + 8 * MIN, 'multi');
add('NTC-A01', '板卡異常', -33 * HOUR, 'multi'); add('NTC-A01', '機房溫度過高', -33 * HOUR + 2 * MIN, 'multi'); add('NTC-A01', '小區離線', -33 * HOUR + 5 * MIN, 'multi');

// 一般事件：平均分布於三區與過去 7 天
const PATTERNS = [
  ['傳輸中斷', '小區離線', '小區離線', '小區離線'], ['電力異常', '小區離線', '小區離線'], ['市電中斷', '電池電壓偏低', '小區離線', '小區離線'],
  ['硬體故障', '小區離線'], ['板卡異常'], ['傳輸異常', '小區離線', '小區離線'], ['小區離線'], ['機房溫度過高', '板卡異常']
];
for (let i = 0; i < FILL; i++) {
  const site = SITES[(i * 7 + ri(0, 2)) % SITES.length];
  const at = -Math.round(13 * HOUR + (i + rnd()) * ((7 * DAY - 14 * HOUR) / FILL));
  pick(PATTERNS).forEach((text, k) => add(site, text, at + (k ? k * ri(40, 240) : 0)));
}

raw.sort((a, b) => a[2] - b[2]);
const alarms = raw.map(([site, text, at, sc], i) => ({ id: 'demo-' + String(i + 1).padStart(3, '0'), site_id: site, text, ts: at, sc }));
const byId = new Map(alarms.map((a) => [a.id, a]));
const RANK = { critical: 4, major: 3, minor: 2, warning: 1 };
const NOTES = ['已通知現場人員，等待回報。', '現場已恢復供電，持續觀察 30 分鐘。', '更換板卡後告警解除。', '與傳輸單位確認為線路施工。'];

const incidents = correlateAlarms(alarms).map((inc) => {
  const list = inc.alarm_ids.map((id) => byId.get(id));
  const first = list[0].ts;
  const age = -first;
  const r = rnd();
  const status = age > 24 * HOUR ? (r < 0.85 ? 'resolved' : 'ack') : age > 6 * HOUR ? (r < 0.5 ? 'resolved' : r < 0.8 ? 'ack' : 'open') : (r < 0.8 ? 'open' : 'ack');
  const hist = [];
  if (status !== 'open') hist.push([first + ri(4, 20) * MIN, 'ack']);
  if (status === 'resolved') hist.push([first + ri(35, 150) * MIN, 'resolved']);
  const rootAlarm = byId.get(inc.root_cause_alarm_id);
  const ruled = inc.root_cause_rule_id !== 'R-DEFAULT';
  return {
    id: 'inc-' + list[0].id, site: inc.site_id, sc: list[0].sc, at: first, status,
    root: rootAlarm.id, rule: inc.root_cause_rule_id, weight: matchRule(rootAlarm.text).severity_weight, sug: inc.suggestion,
    sev: list.map((a) => SEV[a.text]).sort((a, b) => RANK[b] - RANK[a])[0],
    ai: ruled && rnd() < 0.7 ? inc.site_id + ' 於 ' + Math.max(1, Math.round((list.at(-1).ts - first) / 60)) + ' 分鐘內出現 ' + list.length + ' 筆告警，以「' + rootAlarm.text + '」的影響範圍最大。' + inc.suggestion + '。' : null,
    hist, notes: status === 'resolved' && rnd() < 0.5 ? [[first + 25 * MIN, pick(NOTES)]] : [],
    alarms: inc.alarm_ids
  };
});

const scenarios = [
  { id: 'area', title: '區域性斷線', desc: '北區 6 站在 4 分鐘內相繼傳輸中斷。系統依站點各立一筆，需人工判斷是否為同一線路。' },
  { id: 'flap', title: '單站反覆告警', desc: '同一站每 50 分鐘離線一次，共 6 次。間隔超過 15 分鐘，因此各自成案。' },
  { id: 'late', title: '根因較晚出現', desc: '小區先離線，數分鐘後才出現電力或傳輸告警。根因候選會改為權重較高者。' },
  { id: 'edge', title: '15 分鐘邊界', desc: '相差剛好 15 分鐘的告警併入，多 1 秒則另立事件。' },
  { id: 'multi', title: '一次多種告警', desc: '單一站點同時出現電力、傳輸、小區等告警，依權重排出根因候選。' },
  { id: 'none', title: '沒有對應規則', desc: '時鐘、門禁、溫度等告警目前沒有規則，標示為需人工判斷。' }
];

const data = { sites: SITES, scenarios, alarms: alarms.map((a) => [a.id, a.site_id, a.text, SEV[a.text], a.ts]), incidents };
writeFileSync(root + '/dist/demo-data.js', '// 由 scripts/build_demo.mjs 產生，請勿手動修改。內容為合成資料，時間為相對於開啟當下的秒數。\nvar DEMO = ' + JSON.stringify(data) + ';\n');

const stamp = (sec) => new Date((CSV_BASE + sec + 8 * HOUR) * 1000).toISOString().slice(0, 19).replace('T', ' ');
const rows = alarms.map((a) => [a.site_id, a.text, SEV[a.text], stamp(a.ts)].join(','));
writeFileSync(root + '/docs/samples/demo-alarms.csv', '\uFEFFsite_id,description,severity,timestamp\n' + rows.join('\n') + '\n');

const region = (s) => ({ T: { P: '北', Y: '北', X: '中', N: '南' }[s[1]], N: s[2] === 'P' ? '北' : '中', H: '北', C: s[1] === 'H' ? '中' : '南', Y: '中', K: '南', P: '南' }[s[0]]);
const count = (list, key) => list.reduce((o, x) => ({ ...o, [key(x)]: (o[key(x)] || 0) + 1 }), {});
console.log({ alarms: alarms.length, incidents: incidents.length, region: count(incidents, (i) => region(i.site)), status: count(incidents, (i) => i.status), sev: count(incidents, (i) => i.sev), sc: count(incidents, (i) => i.sc || '一般'), last24h: alarms.filter((a) => a.ts > -DAY).length });
