/**
 * src/index.js
 *
 * Cloudflare Workers with Static Assets — 統一入口
 * /api/* 交給下面的路由處理；其餘請求（含 Dashboard 本體）交給 env.ASSETS 靜態資產處理。
 * 這是 2026 年 Cloudflare 官方推薦的新專案架構（取代舊的 Pages + Pages Functions 分離模式）。
 *
 * ⚠️ 這是真正的執行入口，對應 wrangler.toml 的 main = "src/index.js"。
 *
 * CORS：白名單模式。只有在 ALLOWED_ORIGINS 清單內的來源才會拿到
 * Access-Control-Allow-Origin，其餘跨網域來源不給 CORS 標頭（瀏覽器會擋下）。
 * 注意：前端本體(dist/index.html)與 API 同網域，同網域請求本來就不受 CORS 限制，
 * 所以正式前端完全不受此白名單影響；白名單只影響「跨網域」呼叫。
 * 若之後要新增其他允許來源（例如新的測試工具網域），加進 ALLOWED_ORIGINS 即可。
 */

import { handleHealth } from '../workers/routes/health.js';
import { handleIngestCsv } from '../workers/routes/ingest.js';
import { handleWebhook } from '../workers/routes/webhook.js';
import { handleListIncidents, handleGetIncidentDetail, handleListAlarms, handleUpdateIncidentStatus, handleStats, handleResolveFailures, handleCorrelate, handleAddNote, handleListImports, handleListFailures } from '../workers/routes/query.js';
import { errorRes } from '../workers/lib/http.js';
import { guardRead } from '../workers/lib/auth.js';
import { handleQueue } from '../workers/consumer.js';

// 固定路徑路由表
var ROUTES = {
  '/api/health': handleHealth,
  '/api/alarms/import': handleIngestCsv,
  '/api/alarms/webhook': handleWebhook,
  '/api/alarms': handleListAlarms,
  '/api/incidents': handleListIncidents,
  '/api/stats': handleStats,
  '/api/failures/resolve': handleResolveFailures,
  '/api/failures': handleListFailures,
  '/api/imports': handleListImports,
  '/api/correlate': handleCorrelate
};

// 免費額度用盡時 D1 會回傳固定文字；轉成機器可讀錯誤碼，前端顯示額度說明
function isD1Quota(e) {
  return /exceeded D1'?s? free tier|daily row (read|write) limit/i.test((e && e.message) || '');
}

// 寫入路由：由各 handler 以 guardWrite 檢查方法、停用開關與 Token
var WRITE_ROUTES = ['/api/alarms/import', '/api/alarms/webhook', '/api/failures/resolve', '/api/correlate'];

// 預設拒絕：除 /api/health 與寫入路由外，只接受 GET／HEAD，且一律先驗證 Token
async function route(path, request, env) {
  var notes = path.match(/^\/api\/incidents\/([a-zA-Z0-9-]+)\/notes$/);
  if (notes) return handleAddNote(request, env, notes[1]);
  var match = path.match(/^\/api\/incidents\/([a-zA-Z0-9-]+)$/);
  if (match && request.method === 'PATCH') return handleUpdateIncidentStatus(request, env, match[1]);
  if (path !== '/api/health' && WRITE_ROUTES.indexOf(path) === -1) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return errorRes('Method not allowed', 405);
    var denied = await guardRead(request, env);
    if (denied) return denied;
  }
  if (Object.prototype.hasOwnProperty.call(ROUTES, path)) return ROUTES[path](request, env);
  if (!match) return errorRes('找不到路由: ' + path, 404);
  return handleGetIncidentDetail(request, env, match[1]);
}

// CORS 白名單：正式前端網域 + 保留的測試彈性。
// 正式前端與 API 同網域，其實不需要列入（同源不觸發 CORS），
// 但列進來可讓「直接用完整網址開啟前端再跨呼叫」等情境也一律放行，較不易誤擋。
var ALLOWED_ORIGINS = [
  'https://oss-alarm-intelligence.alaakita.workers.dev'
];

// CORS 白名單匹配：回傳這個 Origin 是否放行。
// 額外允許 localhost / 127.0.0.1（任意 port），供本機開發使用；不對其他網域開放。
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.indexOf(origin) !== -1) return true;
  if (/^https?:\/\/localhost(:\d+)?$/.test(origin)) return true;
  if (/^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin)) return true;
  return false;
}

// 依請求來源決定要回哪些 CORS 標頭。
// 命中白名單 → 回該來源 + 允許的方法/標頭；未命中 → 回空物件（不給 CORS 標頭）。
function corsHeadersFor(request) {
  var origin = request.headers.get('Origin');
  if (!isAllowedOrigin(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Ingest-Token',
    'Vary': 'Origin'
  };
}

function withCors(response, request) {
  var newHeaders = new Headers(response.headers);
  var corsHeaders = corsHeadersFor(request);
  Object.keys(corsHeaders).forEach(function (key) {
    newHeaders.set(key, corsHeaders[key]);
  });
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders
  });
}

export default {
  async fetch(request, env) {
    var url = new URL(request.url);
    var path = url.pathname;

    // /api/* 由本 Worker 處理
    if (path.startsWith('/api/')) {
      // 瀏覽器對PATCH等非簡單方法會先送一次OPTIONS預檢請求，
      // 沒有這段的話，實際的PATCH請求永遠送不到下面的邏輯就被瀏覽器擋掉。
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeadersFor(request) });
      }

      try {
        var response = await route(path, request, env);

        return withCors(response, request);
      } catch (e) {
        console.error('API 錯誤: ' + (e.message || String(e)));
        if (isD1Quota(e)) return withCors(errorRes('今日免費額度已用完，台灣時間 08:00 重置', 503, 'QUOTA_D1'), request);
        return withCors(errorRes('伺服器內部錯誤', 500), request);
      }
    }

    // 其餘請求（Dashboard 本體 dist/index.html 等）交給靜態資產處理
    return env.ASSETS.fetch(request);
  },

  // Queue 消費者與 fetch 同一個 Worker，隨主 Worker 一併部署
  async queue(batch, env) {
    return handleQueue(batch, env);
  }
};
