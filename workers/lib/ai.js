// AI 摘要：失敗、逾時或停用時回傳規則庫建議
var DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
var AI_TIMEOUT_MS = 8000;

export async function generateAiSummary(env, siteId, suggestion, alarmTexts) {
  if (!env.AI || env.AI_DISABLED === '1') return suggestion;
  var prompt = '以下是電信站點 ' + siteId + ' 的告警序列（依時間順序）：\n' +
    alarmTexts.join('\n') +
    '\n\n請用一段繁體中文（台灣用語）簡短說明可能的根因與建議處理方式，控制在100字以內。';
  var timer;
  var timeout = new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, AI_TIMEOUT_MS); });
  try {
    var result = await Promise.race([
      env.AI.run(env.AI_MODEL || DEFAULT_MODEL, { messages: [{ role: 'user', content: prompt }] }),
      timeout
    ]);
    return ((result && result.response) || '').trim() || suggestion;
  } catch (e) {
    console.error('AI 摘要失敗: ' + (e.message || String(e)));
    return suggestion;
  } finally {
    clearTimeout(timer);
  }
}
