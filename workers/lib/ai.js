// AI 摘要：失敗、逾時或停用時回傳規則庫建議
var DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
var AI_TIMEOUT_MS = 8000;

// 可能影響服務的動作（停機、斷電、重新啟動）不得由 AI 摘要提出；判斷式須與 dist/index.html 一致
export function isDisruptive(text) {
  var re = /(?:停止|關閉|切斷|斷開|停用|拔除)[^，。；]{0,12}(?:設備|電源|供電|系統|服務|基地台|主機|運作|供應)|關機|重啟|重新啟動|重開機|(?:立即|先)停機/g, m;
  while ((m = re.exec(text))) if (!/勿|不要|不可|不應|不建議|避免/.test(text.slice(Math.max(0, m.index - 4), m.index))) return true;
  return false;
}

export async function generateAiSummary(env, siteId, suggestion, alarmTexts) {
  if (!env.AI || env.AI_DISABLED === '1') return suggestion;
  var prompt = '以下是電信站點 ' + siteId + ' 的告警序列（依時間順序）：\n' +
    alarmTexts.join('\n') +
    '\n\n請用一段繁體中文（台灣用語）簡短說明可能的根因與建議處理方式，控制在100字以內。使用台灣電信用語（基地台、小區離線、傳輸中斷），只寫一段文字，不使用條列與 Markdown 符號。只寫檢查與確認項目，不得建議停機、斷電、關閉或重新啟動設備。MAINS 指市電。';
  var timer;
  var timeout = new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, AI_TIMEOUT_MS); });
  try {
    var result = await Promise.race([
      env.AI.run(env.AI_MODEL || DEFAULT_MODEL, { messages: [{ role: 'user', content: prompt }] }),
      timeout
    ]);
    var text = ((result && result.response) || '').trim().replace(/基站/g, '基地台');
    if (isDisruptive(text)) {
      console.warn('AI 摘要含停機、斷電或重新啟動類建議，改用規則建議');
      return suggestion;
    }
    return text || suggestion;
  } catch (e) {
    console.error('AI 摘要失敗: ' + (e.message || String(e)));
    return suggestion;
  } finally {
    clearTimeout(timer);
  }
}
