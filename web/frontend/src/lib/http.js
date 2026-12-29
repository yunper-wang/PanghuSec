/**
 * HTTP 层（按 API 契约盘点 §1/§2 新实现）。
 * - 路径相对 /api（自动补前缀）；http(s):// 开头视为绝对 URL 原样使用。
 * - 成功无信封：204→null，JSON→对象/数组，其余→text。
 * - 401 派发 window 事件 'panghusec:unauthorized'（AuthProvider 清会话），请求仍抛 ApiError。
 * - 默认超时 60s；timeout=0 表示不限（SSE 长连接）。
 */

export const AUTH_STORAGE_KEY = 'panghusec-auth';
export const UNAUTHORIZED_EVENT = 'panghusec:unauthorized';

let currentToken = null;
export function setAuthToken(token) { currentToken = token || null; }
export function getAuthToken() { return currentToken; }

/** 读本地会话；token 缺失或已过期视为未登录。 */
export function isValidExpiry(expiresAt) {
  if (!expiresAt) return false;
  const t = new Date(expiresAt).getTime();
  return Number.isFinite(t) && t > Date.now();
}

// disposition: exempt-guard（#672 §7 明文登记，禁止编码藏匿）。
// 改名前旧版会话键：只删不读，防止存量活令牌在
// localStorage/sessionStorage 中无限期残留（#659 安全返工）。
// 旧键的值永不被采用，预置旧键等同未登录（fail-closed）。
// 复审条件：下一大版本评估移除本 purge。
const LEGACY_AUTH_STORAGE_KEY = 'cyberstrike-auth';
// M5 埋点：旧键实际存在才计数+弃用日志（格式与服务端一致：
// PANGHU_DEPRECATION v=1 格式（M6 报表），不含键值）。
// 计数位置：globalThis.__panghusecLegacyContractHits[surface]，供 M6 报表读取。
export function recordLegacyContractHit(surface, action) {
  const hits = globalThis.__panghusecLegacyContractHits
    || (globalThis.__panghusecLegacyContractHits = {});
  hits[surface] = (hits[surface] || 0) + 1;
  globalThis.console?.info(`PANGHU_DEPRECATION v=1 ts=${Math.floor(Date.now() / 1000)} item=legacy-auth-storage-purge detail=${action}`);
}
export function purgeLegacyAuthStorage() {
  for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      if (store?.getItem(LEGACY_AUTH_STORAGE_KEY) != null) {
        recordLegacyContractHit('frontend_auth_storage_key', 'purge');
      }
      store?.removeItem(LEGACY_AUTH_STORAGE_KEY);
    } catch { /* ignore */ }
  }
}

export const LAST_USERNAME_KEY = 'panghusec-last-username';
export function readLastUsername() {
  try { return localStorage.getItem(LAST_USERNAME_KEY) || ''; } catch { return ''; }
}
export function writeLastUsername(username) {
  try {
    if (username) localStorage.setItem(LAST_USERNAME_KEY, String(username).trim());
  } catch { /* ignore */ }
}

export function readStoredAuth() {
  purgeLegacyAuthStorage();
  // 人性化（2026-12-29）：勾选「记住登录状态」时令牌存 localStorage，
  // 关标签页/重启浏览器不用反复登录；未勾选仍只存 sessionStorage。
  // 两个存储都查，session 优先（本标签页刚登录的为准）。
  for (const store of [globalThis.sessionStorage, globalThis.localStorage]) {
    try {
      const raw = store?.getItem(AUTH_STORAGE_KEY);
      if (!raw) continue;
      const session = JSON.parse(raw);
      if (!session?.token || !isValidExpiry(session.expiresAt)) {
        store.removeItem(AUTH_STORAGE_KEY);
        continue;
      }
      return session;
    } catch { /* 继续查另一个存储 */ }
  }
  return null;
}

export function writeStoredAuth(session) {
  purgeLegacyAuthStorage();
  try {
    if (!session) {
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      try { localStorage.removeItem(AUTH_STORAGE_KEY); } catch { /* ignore */ }
      return;
    }
    const target = session.remember ? localStorage : sessionStorage;
    const other = session.remember ? sessionStorage : localStorage;
    target.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
    try { other.removeItem(AUTH_STORAGE_KEY); } catch { /* ignore */ }
  } catch { /* 存储不可用时静默，内存态仍可用 */ }
}

// BUG-22 统一上传上限与按大小放宽超时（默认 60s 对大文件不够）
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export function assertUploadSize(file, maxBytes = MAX_UPLOAD_BYTES) {
  if (file && file.size > maxBytes) {
    throw new Error(`文件「${file.name || '未命名'}」超过上传上限 ${Math.round(maxBytes / 1024 / 1024)} MB，请拆分后重试`);
  }
}
export function uploadTimeoutMs(file) {
  const mb = (file?.size || 0) / 1024 / 1024;
  return Math.min(600000, Math.max(60000, Math.round(60000 + mb * 5000)));
}

export class ApiError extends Error {
  constructor(message, { status = 0, payload = null, path = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
    this.path = path;
  }
}

/**
 * 错误文案解析顺序（与旧契约一致）：
 * payload.error 字符串 → error.message（附 error.code）→ payload.message
 * → 非 JSON 文本前 300 字 → 「请求失败（HTTP status）」。
 */
function parseErrorMessage(payload, text, status) {
  if (payload && typeof payload === 'object') {
    const err = payload.error;
    if (typeof err === 'string' && err) return err;
    if (err && typeof err === 'object' && err.message) {
      return err.code ? `${err.message}（${err.code}）` : String(err.message);
    }
    if (typeof payload.message === 'string' && payload.message) return payload.message;
  }
  if (text && !/^\s*</.test(text)) return text.slice(0, 300);
  if (text) return `服务返回了无法识别的内容（HTTP ${status}），请刷新后重试`;
  return `请求失败（HTTP ${status}）`;
}

/** 从任意错误对象取可展示文案；formatCode 可把后端错误码映射成中文。 */
export function errorMessage(error, fallback = '操作失败，请稍后重试', formatCode) {
  if (!error) return fallback;
  if (formatCode && error instanceof ApiError) {
    const code = typeof error.payload?.error === 'string' ? error.payload.error : error.payload?.error?.code;
    const mapped = code ? formatCode(code) : null;
    if (mapped) return mapped;
  }
  const message = error.message || fallback;
  // 人性化：后端英文报错一律翻成人话并给出下一步，不把原始英文抛给用户。
  const HUMAN = [
    [/failed to deserialize query string/i, '请求参数格式不正确，请刷新页面后重试'],
    [/api route not found/i, '接口不存在或后端版本较旧，请更新后重试'],
    [/batch queue not found/i, '该任务队列已删除或不存在，请刷新页面后重试'],
    [/batch task not found/i, '该子任务已删除或不存在（或正在运行），请刷新页面后重试'],
    [/batch queue is still running/i, '队列运行中，不能删除'],
    [/^failed to fetch$/i, '网络请求失败，请检查连接后重试'],
    [/knowledge is disabled/i, '知识库未启用，请先在系统设置里开启'], 
    [/invalid username or password/i, '用户名或密码不正确，请检查后重试（注意大小写和多余空格）'],
    [/too many failed login attempts/i, '登录失败次数过多，已暂时锁定，请稍后再试'],
    [/user is disabled|account.*disabled/i, '该账号已被禁用，请联系管理员'],
    [/current password is incorrect/i, '当前密码不正确，请重新输入'],
    [/at least 8 characters/i, '新密码至少需要 8 位'],
    [/must differ from the current password/i, '新密码不能与当前密码相同'],
    [/must not be the default initial password/i, '新密码不能使用初始密码，请换一个'],
    [/session (expired|invalid)|token (expired|invalid)/i, '登录已过期，请重新登录'],
    [/^unauthorized$/i, '登录已过期，请重新登录'],
    [/^forbidden$|permission denied|insufficient permission/i, '当前账号没有权限做这个操作，请联系管理员开通'],
    [/must change.*password|password change required/i, '请先修改初始密码后再继续'],
    [/request body exceeds/i, '提交的内容太大了，请减小后重试'],
    [/database operation failed|database error/i, '服务暂时忙不过来，请稍后重试；反复出现请联系管理员'],
    [/login failed|failed to update password|password hashing failed/i, '操作没成功，请稍后重试；反复出现请联系管理员'],
    [/^not found$|resource not found/i, '要找的内容不存在，可能已被删除，请刷新页面'],
    [/already exists|duplicate/i, '已经存在同名内容了，请换个名称或直接使用现有的'],
    [/timed? ?out/i, '等太久没响应，请检查网络后重试'],
    [/connection (refused|reset|closed)|network error|econnrefused/i, '连不上服务，请确认服务已启动、网络正常后重试'],
  ];
  for (const [pattern, text] of HUMAN) if (pattern.test(message)) return text;
  // 纯英文长句（后端/框架原文）不裸露：给人话兜底，原文进 console 供排查。
  if (/^[\x00-\x7F]+$/.test(message) && /[a-zA-Z]{3,}/.test(message)
      && !/^(Admin@|http)/i.test(message)) {
    try { console.warn('[api error]', message); } catch { /* ignore */ }
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 401) return '登录已过期，请重新登录';
    if (status === 403) return '当前账号没有权限做这个操作，请联系管理员开通';
    if (status === 404) return '要找的内容不存在，可能已被删除，请刷新页面';
    if (status === 409) return '内容已被他人修改或已存在，请刷新后重试';
    if (status === 413) return '提交的内容太大了，请减小后重试';
    if (status === 429) return '操作太频繁了，请稍等一下再试';
    if (status >= 500) return '服务暂时出问题了，请稍后重试；反复出现请联系管理员';
    return fallback;
  }
  // BUG-R11: 框架层英文报错中文化，不把原始英文直接抛给用户。
  if (/failed to deserialize query string/i.test(message)) {
    return '请求参数格式不正确，请刷新页面后重试';
  }
  if (/api route not found/i.test(message)) return '接口不存在或后端版本较旧，请更新后重试';
  // 已删队列/子任务（如用例转任务后队列被删）不裸露英文。
  if (/batch queue not found/i.test(message)) {
    return '该任务队列已删除或不存在，请刷新页面后重试';
  }
  if (/batch task not found/i.test(message)) {
    return '该子任务已删除或不存在（或正在运行），请刷新页面后重试';
  }
  if (/batch queue is still running/i.test(message)) return '队列运行中，不能删除';
  if (/^failed to fetch$/i.test(message.trim())) return '网络请求失败，请检查连接后重试';
  return message;
}

export function errorProp(error, fallback) {
  return { error: errorMessage(error, fallback) };
}

/**
 * 知识库未启用识别：后端运行时未启用时 /knowledge/* 返回错误
 * 「knowledge is disabled; enable knowledge in settings」（真实后端实测），
 * 或成功响应带 enabled:false。这属于配置状态而非加载失败，
 * 调用方应展示「未启用」空状态，不要计入失败。
 * 只匹配明确的 disabled 信号，其余错误照常按失败处理。
 */
export function isKnowledgeDisabledError(error) {
  if (!error) return false;
  const payload = error.payload;
  if (payload && typeof payload === 'object' && payload.enabled === false) return true;
  const texts = [
    error.message,
    typeof payload?.error === 'string' ? payload.error : payload?.error?.message,
    payload?.error?.code,
    payload?.message
  ];
  return texts.some(text => typeof text === 'string' && /knowledge is disabled/i.test(text));
}

function buildUrl(path, query) {
  const base = /^https?:\/\//i.test(path) ? path : `/api${path.startsWith('/') ? '' : '/'}${path}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) value.forEach(v => { if (v !== undefined && v !== null && v !== '') params.append(key, v); });
    else params.append(key, value);
  }
  const qs = params.toString();
  return qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base;
}

function isPlainBody(body) {
  return body !== undefined && body !== null &&
    !(body instanceof FormData) && !(body instanceof Blob) &&
    typeof body !== 'string' && !(body instanceof URLSearchParams);
}

// 页面组件卸载时自动中止其 GET：useResource 等通过 runWithAbortSignal 绑定默认信号。
let ambientSignal = null;
export function runWithAbortSignal(signal, fn) {
  const prev = ambientSignal;
  ambientSignal = signal || null;
  try { return fn(); } finally { ambientSignal = prev; }
}

async function request(path, options = {}) {
  const { method = 'GET', body, query, headers = {}, signal, raw = false, timeout = 60000 } = options;
  const url = buildUrl(path, query);
  const finalHeaders = { Accept: raw ? '*/*' : 'application/json', ...headers };
  if (currentToken && !('Authorization' in finalHeaders)) {
    finalHeaders.Authorization = `Bearer ${currentToken}`;
  }
  let finalBody;
  if (body !== undefined && body !== null) {
    if (isPlainBody(body)) {
      finalBody = JSON.stringify(body);
      if (!('Content-Type' in finalHeaders)) finalHeaders['Content-Type'] = 'application/json';
    } else {
      finalBody = body;
    }
  }

  const controller = new AbortController();
  const signals = [signal, method === 'GET' ? ambientSignal : null].filter(Boolean);
  const onAbort = () => controller.abort();
  signals.forEach(s => { if (s.aborted) controller.abort(); else s.addEventListener('abort', onAbort, { once: true }); });
  let timedOut = false;
  const timer = timeout > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeout) : null;

  let response;
  try {
    response = await fetch(url, { method, headers: finalHeaders, body: finalBody, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError(timedOut ? '请求超时，请稍后重试' : '请求已取消', { status: 0, path });
    }
    throw new ApiError('网络连接失败，请检查网络或服务状态', { status: 0, path });
  } finally {
    if (timer) clearTimeout(timer);
    signals.forEach(s => s.removeEventListener('abort', onAbort));
  }

  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
  }
  if (raw) {
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let payload = null;
      try { payload = JSON.parse(text); } catch { /* 非 JSON */ }
      throw new ApiError(parseErrorMessage(payload, text, response.status),
        { status: response.status, payload, path });
    }
    return response;
  }
  if (response.status === 204) return null;
  const text = await response.text().catch(() => '');
  const contentType = response.headers.get('content-type') || '';
  let payload = null;
  if (text && contentType.includes('application/json')) {
    try { payload = JSON.parse(text); } catch { payload = null; }
  }
  if (!response.ok) {
    throw new ApiError(parseErrorMessage(payload, payload ? '' : text, response.status),
      { status: response.status, payload, path });
  }
  return payload !== null ? payload : text;
}

export const api = {
  get: (path, query, options) => request(path, { ...options, method: 'GET', query }),
  post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
  put: (path, body, options) => request(path, { ...options, method: 'PUT', body }),
  patch: (path, body, options) => request(path, { ...options, method: 'PATCH', body }),
  del: (path, options) => request(path, { ...options, method: 'DELETE' }),
  raw: (path, options) => request(path, { ...options, raw: true }),
  request
};

function filenameFromDisposition(header) {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) { try { return decodeURIComponent(star[1]); } catch { return star[1]; } }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : null;
}

/** 下载文件：优先调用方 filename，其次 Content-Disposition；返回实际文件名。 */
export async function downloadFile(path, { query, filename, method = 'GET', body, timeout = 120000 } = {}) {
  const response = await request(path, { method, query, body, raw: true, timeout });
  const name = filename || filenameFromDisposition(response.headers.get('content-disposition')) || 'download';
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

/**
 * 消费 SSE 响应体：逐行 `data: <JSON>`，`data: [DONE]` 结束；
 * 空行/非 data 行/坏 JSON 静默忽略（与旧协议一致）。
 */
export const SSE_IDLE_TIMEOUT_MS = 90000;
export async function consumeEventStream(response, onEvent, idleTimeoutMs = SSE_IDLE_TIMEOUT_MS) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const handleLine = line => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return false;
    const data = trimmed.slice(5).trim();
    if (data === '[DONE]') return true;
    if (!data) return false;
    try { onEvent(JSON.parse(data)); } catch { /* 坏 JSON 忽略 */ }
    return false;
  };
  for (;;) {
    let idleTimer = null;
    const readPromise = reader.read();
    const { done, value } = idleTimeoutMs > 0
      ? await Promise.race([
        readPromise,
        new Promise((_, reject) => {
          idleTimer = setTimeout(() => {
            reject(new ApiError('流式连接长时间无数据，已断开，请重试', { status: 0 }));
            reader.cancel().catch(() => {});
          }, idleTimeoutMs);
        })
      ]).finally(() => clearTimeout(idleTimer))
      : await readPromise;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (handleLine(line)) { try { await reader.cancel(); } catch { /* 已关闭 */ } return; }
    }
  }
  if (buffer) handleLine(buffer);
}

/**
 * POST 流式请求（chat 等）：返回 abort 函数。
 * onEvent(事件对象) / onError(ApiError) / onClose()。
 */
export function postStream(path, body, { onEvent, onError, onClose, signal } = {}) {
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  (async () => {
    try {
      const response = await request(path, {
        method: 'POST', body, raw: true, timeout: 0, signal: controller.signal,
        headers: { Accept: 'text/event-stream' }
      });
      await consumeEventStream(response, evt => onEvent?.(evt));
      onClose?.();
    } catch (err) {
      if (controller.signal.aborted && err?.message === '请求已取消') { onClose?.(); return; }
      onError?.(err instanceof ApiError ? err : new ApiError(errorMessage(err)));
    }
  })();
  return () => controller.abort();
}
