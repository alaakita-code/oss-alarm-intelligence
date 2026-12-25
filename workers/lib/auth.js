// 寫入端點的停用開關與 Token 檢查。通過回傳 null，否則回傳錯誤 Response。
import { errorRes } from './http.js';

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Token 比對（SHA-256 後逐位元組比較）。通過回傳 null，否則回傳錯誤 Response。
async function checkToken(request, env) {
  if (!env.INGEST_TOKEN) return errorRes('伺服器尚未設定 Token', 503, 'NOT_CONFIGURED');
  var given = await digest(request.headers.get('X-Ingest-Token') || '');
  var expected = await digest(env.INGEST_TOKEN);
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
  return diff === 0 ? null : errorRes('未授權：請在系統頁填入 Token', 401, 'UNAUTHORIZED');
}

async function requireWrite(request, env) {
  if (env.WRITE_DISABLED === '1') return errorRes('寫入功能目前停用中', 503, 'WRITE_DISABLED');
  return checkToken(request, env);
}

// 讀取端點守衛：在存取 D1 之前先驗證 Token，避免匿名請求消耗讀取額度
export async function guardRead(request, env) {
  return checkToken(request, env);
}

// 寫入端點共用守衛：先檢查 HTTP 方法，再檢查停用開關與 Token
export async function guardWrite(request, env, method) {
  if (request.method !== method) return errorRes('Method not allowed', 405);
  return requireWrite(request, env);
}
