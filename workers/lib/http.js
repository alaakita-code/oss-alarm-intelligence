// 共用 HTTP 與時間工具
export function jsonRes(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json' } });
}

// code 為機器可讀的錯誤碼（UNAUTHORIZED、NOT_CONFIGURED、WRITE_DISABLED、QUOTA_D1），前端依此顯示對應狀態
export function errorRes(error, status, code) {
  var body = { ok: false, error: error };
  if (code) body.code = code;
  return jsonRes(body, status || 400);
}

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}
