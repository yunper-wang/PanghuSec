/**
 * PanghuSec 后端调用层（处置队列面板专用）。
 *
 * 端点全部对照 Rust 路由核实，不编造：
 *   POST /api/auth/login          server.rs login
 *   GET  /api/auth/validate       server.rs validate
 *   GET  /api/projects?limit=500  server.rs list_projects（limit 上限 500）
 *   GET  /api/roles               server.rs roles::list_roles
 *   POST /api/agent/stream        server.rs runtime_stream（单智能体）
 *   POST /api/multi-agent/stream  server.rs runtime_stream（body 带 orchestration）
 *   POST /api/agent-loop/cancel   compat.rs cancel_agent_loop（body: conversationId）
 *   POST /api/evidence/import     server.rs evidence::import_evidence
 *                                 （source 仅允许 browser_extension 等登记值）
 * 流式请求体字段对照 runtime.rs ChatRequest（camelCase）：
 *   message / conversationId / projectId / role / orchestration。
 * SSE 事件类型对照 server/runtime_routes.rs 的事件映射：
 *   progress / response_delta / response / conversation / tool_call /
 *   tool_result / thinking_stream_delta / hitl_* / usage / heartbeat /
 *   error / cancelled / timeout / done。
 */

/** 作业模式：文案对齐 Web 对话页模式口径。 */
const AGENT_MODES = [
  { id: 'single', label: '单智能体', path: '/api/agent/stream' },
  { id: 'deep', label: '深度探索（多智能体）', path: '/api/multi-agent/stream', orchestration: 'deep' },
  { id: 'plan_execute', label: '计划执行（多智能体）', path: '/api/multi-agent/stream', orchestration: 'plan_execute' },
  { id: 'supervisor', label: '监督协作（多智能体）', path: '/api/multi-agent/stream', orchestration: 'supervisor' },
];

const API_ROUTES = {
  login: '/api/auth/login',
  validate: '/api/auth/validate',
  projects: '/api/projects?limit=500',
  roles: '/api/roles',
  cancel: '/api/agent-loop/cancel',
  evidenceImport: '/api/evidence/import',
};

function agentModeById(id) {
  return AGENT_MODES.find((m) => m.id === id) || AGENT_MODES[0];
}

function bearerHeaders(token, extra) {
  return Object.assign({ Authorization: `Bearer ${token}` }, extra || {});
}

/** 把非 2xx 响应收敛为带 status 的 Error；优先取后端 error 字段。 */
function httpError(status, json, text) {
  const err = new Error((json && json.error) || text || `HTTP ${status}`);
  err.status = status;
  return err;
}

async function apiFetch(baseUrl, path, options = {}) {
  let res;
  try {
    res = await fetch(baseUrl + path, options);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const detail = err instanceof Error ? err.message : String(err);
    const wrapped = new Error(
      `无法连接 ${baseUrl}。请确认 PanghuSec 正在运行、网络可达，` +
      `且已在本浏览器信任其 HTTPS 证书${detail ? `（${detail}）` : ''}`
    );
    wrapped.network = true;
    wrapped.cause = err;
    throw wrapped;
  }
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch (_) { json = null; }
  }
  if (!res.ok) throw httpError(res.status, json, text);
  return json;
}

/**
 * 登录并校验会话。用户名先 trim 且不超过 64 字（与后端账号口径一致），
 * 密码原样发送、不落盘。登录响应含 token 与 expires_at（session_json）。
 */
async function loginAndValidate(baseUrl, username, password, signal) {
  const name = String(username || '').trim();
  if (!name || [...name].length > 64) {
    throw new Error('Username is required and must not exceed 64 characters');
  }
  const login = await apiFetch(baseUrl, API_ROUTES.login, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username: name, password }),
    signal,
  });
  const token = login && login.token;
  if (!token) throw new Error('登录响应缺少 token');
  await validateTokenSession(baseUrl, token, signal);
  return { token, expiresAt: (login && login.expires_at) || '' };
}

async function validateTokenSession(baseUrl, token, signal) {
  await apiFetch(baseUrl, API_ROUTES.validate, {
    method: 'GET',
    headers: bearerHeaders(token),
    signal,
  });
}

/** 项目下拉项：首项为「不关联项目」（空 id，发送时不带 projectId）。 */
async function fetchProjects(baseUrl, token, signal) {
  const data = await apiFetch(baseUrl, API_ROUTES.projects, {
    headers: bearerHeaders(token),
    signal,
  });
  const items = [{ id: '', label: '（不关联项目）' }];
  for (const p of (data && data.projects) || []) {
    if (!p || !p.id) continue;
    const label = (p.name || p.id) + (p.status === 'archived' ? '［已归档］' : '');
    items.push({ id: p.id, label });
  }
  return items;
}

/**
 * 角色下拉项：只列启用角色；服务端默认角色名为「默认」，
 * 在面板口径里收敛为首项「默认角色」（空 id，发送时不带 role）。
 */
async function fetchRoles(baseUrl, token, signal) {
  const data = await apiFetch(baseUrl, API_ROUTES.roles, {
    headers: bearerHeaders(token),
    signal,
  });
  const names = [];
  for (const r of (data && data.roles) || []) {
    if (!r || !r.name || r.enabled === false || r.name === '默认') continue;
    names.push(r.name);
  }
  names.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return [{ id: '', label: '默认角色' }].concat(names.map((n) => ({ id: n, label: n })));
}

function extractConversationId(ev) {
  if (!ev || typeof ev !== 'object') return '';
  const direct = ev.conversationId || (ev.data && ev.data.conversationId);
  return direct ? String(direct).trim() : '';
}

/**
 * 逐帧解析 SSE：兼容 \r\n、多行 data: 与注释行（: 开头）。
 * 回调 onEvent(type, message, ev)；收到 done 或流结束时回调 onDone 一次。
 */
async function pumpSse(res, handlers) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines = [];
  let finished = false;

  const dispatch = () => {
    if (!dataLines.length) return false;
    const raw = dataLines.join('\n');
    dataLines = [];
    let ev;
    try { ev = JSON.parse(raw); } catch (_) { return false; }
    const type = ev.type || '';
    if (handlers.onEvent) handlers.onEvent(type, ev.message || '', ev);
    return type === 'done';
  };

  const feedLine = (line) => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return false;
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    return false;
  };

  while (!finished) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, cut).replace(/\r$/, '');
      buffer = buffer.slice(cut + 1);
      if (feedLine(line)) { finished = true; break; }
    }
  }
  if (!finished && buffer) feedLine(buffer.replace(/\r$/, ''));
  if (!finished) dispatch();
  if (handlers.onDone) handlers.onDone();
}

/**
 * 把一条处置指令送入作业并流式回收结果。
 * options: { message, role, projectId, agentMode }
 * handlers: { setAbortController, onEvent, onDone }
 */
async function streamTest(baseUrl, token, options, handlers) {
  const mode = agentModeById(options.agentMode);
  const body = { message: options.message };
  if (options.projectId) body.projectId = options.projectId;
  if (options.role) body.role = options.role;
  if (mode.orchestration) body.orchestration = mode.orchestration;

  const controller = new AbortController();
  if (handlers.setAbortController) handlers.setAbortController(controller);

  let res;
  try {
    res = await fetch(baseUrl + mode.path, {
      method: 'POST',
      headers: bearerHeaders(token, {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      }),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const wrapped = new Error(`无法连接 ${baseUrl}，作业未能送达`);
    wrapped.network = true;
    wrapped.cause = err;
    throw wrapped;
  }
  if (!res.ok) {
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
    throw httpError(res.status, json, text);
  }
  await pumpSse(res, handlers);
}

/** 停止作业：服务端按 conversationId 取消（无活跃任务时后端返回 404）。 */
async function cancelByConversationId(baseUrl, token, conversationId) {
  return apiFetch(baseUrl, API_ROUTES.cancel, {
    method: 'POST',
    headers: bearerHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ conversationId }),
  });
}

/**
 * 把捕获的 HTTP 交换存入证据账本。
 * payload 字段对照 evidence.rs EvidenceImportRequest（snake_case）；
 * 响应含 evidence_id。
 */
async function importEvidence(baseUrl, token, payload, signal) {
  return apiFetch(baseUrl, API_ROUTES.evidenceImport, {
    method: 'POST',
    headers: bearerHeaders(token, {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: JSON.stringify(payload),
    signal,
  });
}
