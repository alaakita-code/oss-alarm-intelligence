// workers/routes/webhook.js
// 對應 AC-2: Webhook
//   - POST合法payload -> 立即回202(不等背景處理完成)
//   - 原始payload先進Queue，Consumer失敗時訊息保留可重試(Queue原生行為)

import { normalizeAlarmRow } from '../lib/normalize.js';
import { guardWrite } from '../lib/auth.js';
import { jsonRes, errorRes, nowSec } from '../lib/http.js';

export async function handleWebhook(request, env) {
  var denied = await guardWrite(request, env, 'POST');
  if (denied) return denied;

  var payload;
  try {
    payload = await request.json();
  } catch (e) {
    return errorRes('Body 必須為合法 JSON', 400);
  }

  // 先做基本結構檢查（不做完整正規化，完整正規化留給consumer背景處理）
  var quickCheck = normalizeAlarmRow(payload);
  if (!quickCheck.ok) {
    return errorRes(quickCheck.error, 400);
  }

  // 立即回202，實際處理丟給Queue consumer背景做
  await env.ALARM_QUEUE.send({ type: 'webhook_alarm', alarm_id: crypto.randomUUID(), payload: payload, received_at: nowSec() });

  return jsonRes({ ok: true, accepted: true }, 202);
}
