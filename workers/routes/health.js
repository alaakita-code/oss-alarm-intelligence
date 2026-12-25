// workers/routes/health.js
import { jsonRes } from '../lib/http.js';

export async function handleHealth(request, env) {
  var checks = {
    d1: false,
    r2: false,        // 選用：未啟用R2訂閱時此項為false屬正常，不影響整體健康判定
    queue: false,
    ai: false
  };

  try {
    if (env.DB) {
      await env.DB.prepare('SELECT 1').first();
      checks.d1 = true;
    }
  } catch (e) { /* leave false */ }

  checks.r2 = !!env.RAW_BUCKET;
  checks.queue = !!env.ALARM_QUEUE;
  checks.ai = !!env.AI;

  // R2為選用資源，健康判定只看D1/Queue；AI 為選用（失敗時自動退回規則建議），僅回報狀態
  var allOk = checks.d1 && checks.queue;

  return jsonRes({ ok: allOk, checks: checks }, allOk ? 200 : 503);
}
