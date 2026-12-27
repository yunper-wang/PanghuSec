/* global chrome, loadConfig, saveConfig, baseUrlFrom, ensureHostPermission,
   loginAndValidate, validateTokenSession, fetchCatalogCached, invalidateCatalogCache,
   streamTest, cancelByConversationId, importEvidence, extractConversationId,
   AGENT_MODES, agentModeById, toPrompt, defaultInstruction, markdownToHtml,
   formatRequestDisplay, formatResponseDisplay, PANGHU_LIMITS,
   isExtensionContextError, isTokenExpiredByTime, tokenExpiresWithin,
   formatTokenExpiryHint, isAuthHttpStatus, isNetworkFetchError,
   TOKEN_WARN_BEFORE_MS */

/**
 * 守望台处置队列面板。
 *
 * 信息架构对齐 Web 守望台：值守带先报「今日值守 / 待你处置」，
 * 捕获即队列项（待处置 → 已送作业 / 已存证据），作业记录单独成列，
 * 处置结果（推进进度 + 结论）占主区。所有数字由队列与作业真实派生，
 * 不放假进度。状态词与 Web 口径一致：待处置、运行中、已完成、已停止。
 */

const state = {
  config: {},
  entries: [],            // 捕获队列（新在前）
  runs: [],               // 作业记录（新在前）
  disposition: new Map(), // entryId -> { dispatched, evidenceId }
  selectedEntryId: null,
  selectedRunId: null,
  queueFilter: 'all',     // all | pending | dispatched | evidence
  inspectedTabId: null,
  token: '',
  tokenExpiresAt: '',
  captureEnabled: true,
};

let bgPort = null;
let activeAbort = null;
let activeRunId = null;
let validateAbort = null;
let validating = false;
let searchTimer = null;
let reconnectTimer = null;
let tokenTimer = null;
let probeInFlight = null;
let lastProbeAt = 0;
let flushScheduled = false;
let pendingFlush = { progress: null, final: null };
let finalRenderedLen = 0;
let markdownToken = 0;

const TOKEN_TICK_MS = 30 * 1000;
const PROBE_MIN_GAP_MS = 5000;
const RUN_STATUS_LABEL = {
  running: '运行中', done: '已完成', error: '失败',
  cancelling: '停止中', cancelled: '已停止',
};

const $ = (id) => document.getElementById(id);

/* ---------------- 上下文与后台连接 ---------------- */

function extensionAlive() {
  try {
    return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch (_) {
    return false;
  }
}

function showContextBanner(show) {
  $('ctx-banner').classList.toggle('hidden', !show);
}

function stopOnContextLoss() {
  if (tokenTimer) { clearInterval(tokenTimer); tokenTimer = null; }
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  bgPort = null;
  showContextBanner(true);
}

function onContextLoss(err) {
  if (!isExtensionContextError(err)) return false;
  stopOnContextLoss();
  return true;
}

function runtimeSendMessage(msg) {
  if (!extensionAlive()) {
    showContextBanner(true);
    return Promise.reject(new Error('扩展上下文已失效'));
  }
  return chrome.runtime.sendMessage(msg);
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectBackground, delayMs);
}

function connectBackground() {
  reconnectTimer = null;
  if (!extensionAlive()) { showContextBanner(true); bgPort = null; return; }
  showContextBanner(false);
  try {
    if (!chrome.devtools || !chrome.devtools.inspectedWindow) {
      scheduleReconnect(1000);
      return;
    }
    state.inspectedTabId = chrome.devtools.inspectedWindow.tabId;
    bgPort = chrome.runtime.connect({ name: 'panghu-panel' });
  } catch (_) {
    if (!extensionAlive()) { showContextBanner(true); bgPort = null; return; }
    scheduleReconnect(1000);
    return;
  }
  bgPort.postMessage({
    type: 'subscribe',
    tabId: state.inspectedTabId,
    filterApiOnly: $('filter-api').checked,
  });
  bgPort.onMessage.addListener((msg) => {
    if (msg.type === 'list') {
      state.entries = msg.entries || [];
      pruneDisposition();
      renderQueue();
    } else if (msg.type === 'entry') {
      state.entries.unshift(msg.entry);
      if (state.entries.length > PANGHU_LIMITS.MAX_CAPTURED) {
        state.entries.length = PANGHU_LIMITS.MAX_CAPTURED;
        pruneDisposition();
      }
      renderQueue();
    }
  });
  bgPort.onDisconnect.addListener(() => {
    bgPort = null;
    if (!extensionAlive()) { showContextBanner(true); return; }
    scheduleReconnect(1000);
  });
}

function pruneDisposition() {
  const alive = new Set(state.entries.map((e) => e.id));
  for (const id of state.disposition.keys()) {
    if (!alive.has(id)) state.disposition.delete(id);
  }
}

/* ---------------- 值守带：状态与真实数字 ---------------- */

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' status-' + kind : '');
  updateConnSummary();
}

function endpointLabel() {
  const scheme = $('https').checked ? 'https' : 'http';
  const host = ($('host').value || '').trim() || '127.0.0.1';
  const port = ($('port').value || '').trim() || '8080';
  return `${scheme}://${host}:${port}`;
}

function updateConnSummary() {
  const el = $('conn-summary');
  el.textContent = endpointLabel();
  el.classList.toggle('conn-summary--ok',
    !!state.token && !isTokenExpiredByTime(state.tokenExpiresAt));
}

function setConnExpanded(expanded) {
  $('watch').classList.toggle('watch--conn-collapsed', !expanded);
  const btn = $('btn-conn-toggle');
  btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  btn.textContent = expanded ? '收起连接' : '连接';
}

function dispositionOf(entryId) {
  return state.disposition.get(entryId) || null;
}

function isPending(entry) {
  const d = dispositionOf(entry.id);
  return !d || (!d.dispatched && !d.evidenceId);
}

function queueCounts() {
  let pending = 0;
  let evidence = 0;
  for (const e of state.entries) {
    if (isPending(e)) pending += 1;
    const d = dispositionOf(e.id);
    if (d && d.evidenceId) evidence += 1;
  }
  const running = state.runs.filter(
    (r) => r.status === 'running' || r.status === 'cancelling').length;
  const done = state.runs.filter((r) => r.status === 'done').length;
  return { pending, evidence, running, done, total: state.entries.length };
}

function renderWatch() {
  const c = queueCounts();
  $('stat-pending').textContent = String(c.pending);
  $('stat-running').textContent = String(c.running);
  $('stat-done').textContent = String(c.done);
  $('stat-evidence').textContent = String(c.evidence);

  const el = $('watch-sentence');
  if (!state.captureEnabled && c.pending === 0 && c.running === 0) {
    el.textContent = '捕获已暂停。恢复捕获后，新的请求会进入处置队列。';
  } else if (c.running > 0 && c.pending > 0) {
    el.innerHTML = `有 <b>${c.running} 项作业</b>运行中，另有 <b>${c.pending} 条捕获</b>待你处置。`;
  } else if (c.running > 0) {
    el.innerHTML = `有 <b>${c.running} 项作业</b>运行中，处置结果在下方实时推进。`;
  } else if (c.pending > 0) {
    el.innerHTML = `当前有 <b>${c.pending} 条捕获</b>待你处置，选中后可一键送入作业。`;
  } else if (c.total > 0) {
    el.textContent = '暂无待处置事项，可以开始新的安全作业。';
  } else {
    el.textContent = '暂无待处置事项。打开目标页面，捕获会出现在这里。';
  }
}

/* ---------------- 会话：校验、探活、失效 ---------------- */

function refreshAuthStatus() {
  if (!state.token) { setStatus('未校验', ''); return; }
  if (isTokenExpiredByTime(state.tokenExpiresAt)) {
    setStatus('会话已过期，请重新校验连接', 'error');
    return;
  }
  const kind = tokenExpiresWithin(state.tokenExpiresAt, TOKEN_WARN_BEFORE_MS) ? 'warn' : 'ok';
  setStatus(formatTokenExpiryHint(state.tokenExpiresAt), kind);
}

async function clearAuthSession(message) {
  state.token = '';
  state.tokenExpiresAt = '';
  try {
    await saveConfig({ token: '', tokenExpiresAt: '' });
  } catch (err) {
    if (onContextLoss(err)) return;
    throw err;
  }
  invalidateCatalogCache();
  setStatus(message || '未校验', message ? 'error' : '');
  setConnExpanded(true);
  updateActionButtons();
}

async function handleAuthFailure(err, fallback) {
  if (err && isAuthHttpStatus(err.status)) {
    await clearAuthSession(fallback || '令牌无效或已过期，请重新校验连接');
    return true;
  }
  return false;
}

async function probeTokenOnServer(force) {
  if (!extensionAlive()) { stopOnContextLoss(); return; }
  if (!state.token || isTokenExpiredByTime(state.tokenExpiresAt)) return;
  if (!force && Date.now() - lastProbeAt < PROBE_MIN_GAP_MS) return;
  if (probeInFlight) return probeInFlight;
  probeInFlight = (async () => {
    try {
      const baseUrl = baseUrlFrom(await loadConfig());
      await validateTokenSession(baseUrl, state.token);
      lastProbeAt = Date.now();
      refreshAuthStatus();
    } catch (err) {
      if (onContextLoss(err)) return;
      lastProbeAt = Date.now();
      if (await handleAuthFailure(err, '服务端已重启或令牌失效，请重新校验连接')) return;
      if (isNetworkFetchError(err)) {
        setStatus('无法连接服务端，请确认 PanghuSec 正在运行', 'warn');
      } else {
        setStatus('校验失败：' + err.message, 'warn');
      }
    } finally {
      probeInFlight = null;
    }
  })();
  return probeInFlight;
}

async function ensureAuthReady() {
  if (!state.token) {
    setStatus('请先校验连接', 'warn');
    setConnExpanded(true);
    return false;
  }
  if (isTokenExpiredByTime(state.tokenExpiresAt)) {
    await clearAuthSession('会话已过期，请重新校验连接');
    return false;
  }
  try {
    await probeTokenOnServer(true);
    return !!state.token;
  } catch (_) {
    return false;
  }
}

function startTokenWatch() {
  if (tokenTimer) clearInterval(tokenTimer);
  tokenTimer = setInterval(async () => {
    if (!extensionAlive()) { stopOnContextLoss(); return; }
    if (!state.token) return;
    if (isTokenExpiredByTime(state.tokenExpiresAt)) {
      await clearAuthSession('会话已过期，请重新校验连接');
      return;
    }
    await probeTokenOnServer();
  }, TOKEN_TICK_MS);
}

function connectionConfigFromForm() {
  return {
    username: $('username').value.trim(),
    host: $('host').value.trim(),
    port: $('port').value.trim(),
    https: $('https').checked,
    filterApiOnly: $('filter-api').checked,
    renderMarkdown: $('render-md').checked,
    showDebugEvents: $('debug-events').checked,
  };
}

async function persistConnection() {
  try {
    await saveConfig(connectionConfigFromForm());
  } catch (err) {
    onContextLoss(err);
  }
}

async function onValidate() {
  if (validating) {
    if (validateAbort) validateAbort.abort();
    setStatus('正在取消…', 'warn');
    return;
  }
  validating = true;
  state.token = '';
  state.tokenExpiresAt = '';
  invalidateCatalogCache();
  updateActionButtons();
  const fields = ['host', 'port', 'https', 'username', 'password'];
  for (const id of fields) $(id).disabled = true;
  validateAbort = new AbortController();
  $('btn-validate').textContent = '取消';
  setStatus('正在校验…', 'pending');

  const nextConfig = connectionConfigFromForm();
  const baseUrl = baseUrlFrom(nextConfig);
  const password = $('password').value;
  let hostPermission;
  try {
    // 必须在首个 await 前同步发起，Chrome 才把可选权限弹窗
    // 关联到这次点击手势（见 lib/storage.js ensureHostPermission）。
    hostPermission = ensureHostPermission(baseUrl);
  } catch (err) {
    hostPermission = Promise.reject(err);
  }

  try {
    await hostPermission;
    await saveConfig(Object.assign({}, nextConfig, { token: '', tokenExpiresAt: '' }));
    state.config = Object.assign({}, state.config, nextConfig);
    const auth = await loginAndValidate(
      baseUrl, nextConfig.username, password, validateAbort.signal);
    state.token = auth.token;
    state.tokenExpiresAt = auth.expiresAt || '';
    await saveConfig({ token: state.token, tokenExpiresAt: state.tokenExpiresAt });
    invalidateCatalogCache();
    refreshAuthStatus();
    startTokenWatch();
    setConnExpanded(false);
  } catch (err) {
    if (onContextLoss(err)) return;
    if (err.name === 'AbortError') {
      setStatus('已取消', 'warn');
    } else {
      state.token = '';
      state.tokenExpiresAt = '';
      try {
        await saveConfig({ token: '', tokenExpiresAt: '' });
      } catch (saveErr) {
        onContextLoss(saveErr);
      }
      setStatus('校验失败：' + err.message, 'error');
      setConnExpanded(true);
    }
  } finally {
    for (const id of fields) $(id).disabled = false;
    validating = false;
    validateAbort = null;
    $('btn-validate').textContent = '校验连接';
    updateActionButtons();
  }
}

/* ---------------- 处置队列渲染 ---------------- */

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function selectedEntry() {
  return state.entries.find((e) => e.id === state.selectedEntryId) || null;
}

function selectedRun() {
  return state.runs.find((r) => r.id === state.selectedRunId) || null;
}

function dispositionBadge(entry) {
  const d = dispositionOf(entry.id);
  if (!d || (!d.dispatched && !d.evidenceId)) {
    return '<span class="disposition disposition--pending">待处置</span>';
  }
  if (d.dispatched && d.evidenceId) {
    return '<span class="disposition disposition--evidence">已送作业 · 已存证据</span>';
  }
  if (d.dispatched) {
    return '<span class="disposition disposition--dispatched">已送作业</span>';
  }
  return '<span class="disposition disposition--evidence">已存证据</span>';
}

function entryMatches(entry) {
  const q = ($('search').value || '').trim().toLowerCase();
  if (q && !(entry.url || '').toLowerCase().includes(q)
      && !(entry.title || '').toLowerCase().includes(q)) return false;
  const d = dispositionOf(entry.id);
  switch (state.queueFilter) {
    case 'pending': return isPending(entry);
    case 'dispatched': return !!(d && d.dispatched);
    case 'evidence': return !!(d && d.evidenceId);
    default: return true;
  }
}

function renderQueue() {
  const ul = $('request-list');
  ul.innerHTML = '';
  let shown = 0;
  for (const e of state.entries) {
    if (!entryMatches(e)) continue;
    shown += 1;
    const li = document.createElement('li');
    li.dataset.id = e.id;
    if (e.id === state.selectedEntryId) li.classList.add('selected');
    const st = e.responseStatus || 0;
    const stClass = st >= 200 && st < 400 ? 'status-ok' : 'status-err';
    li.innerHTML =
      `<span class="method">${escapeHtml(e.method || 'GET')}</span>` +
      `<span class="${stClass}">${st || '—'}</span>` +
      `<span class="req-main">` +
      `<span class="req-path" title="${escapeHtml(e.url || '')}">${escapeHtml(e.title || e.url || '')}</span>` +
      dispositionBadge(e) +
      `</span>`;
    li.addEventListener('click', () => selectEntry(e.id));
    ul.appendChild(li);
  }
  $('queue-empty').classList.toggle('hidden', shown > 0);
  if (shown === 0 && state.entries.length > 0) {
    $('queue-empty').textContent = '当前筛选下没有事项。换个状态或清空搜索看看。';
  } else if (shown === 0) {
    $('queue-empty').textContent = state.captureEnabled
      ? '暂无待处置事项。打开目标页面，捕获会出现在这里。'
      : '捕获已暂停。恢复捕获后，新的请求会进入处置队列。';
  }
  renderWatch();
  updateActionButtons();
}

function selectEntry(id) {
  state.selectedEntryId = id;
  const e = selectedEntry();
  $('request-list').querySelectorAll('li').forEach((li) => {
    li.classList.toggle('selected', li.dataset.id === id);
  });
  if (!e) return;
  $('view-request').textContent = formatRequestDisplay(e);
  $('view-response').textContent = formatResponseDisplay(e);
  updateActionButtons();
}

function markDisposition(entryId, patch) {
  const prev = dispositionOf(entryId) || {};
  state.disposition.set(entryId, Object.assign({}, prev, patch));
  renderQueue();
}

function updateActionButtons() {
  const authed = !!state.token;
  const entry = selectedEntry();
  $('btn-send').disabled = !entry || !authed;
  $('btn-save-evidence').disabled = !entry || entry.isPageContext || !authed;
  $('btn-latest-xhr').disabled = !authed;
  $('btn-stop').disabled = !activeRunId;
}

/* ---------------- 捕获开关 ---------------- */

function renderCaptureToggle() {
  const btn = $('btn-capture-toggle');
  btn.classList.toggle('btn--capture-on', state.captureEnabled);
  btn.classList.toggle('btn--capture-off', !state.captureEnabled);
  btn.setAttribute('aria-pressed', state.captureEnabled ? 'true' : 'false');
  btn.textContent = state.captureEnabled ? '● 捕获中' : '○ 已暂停';
  $('sidebar').classList.toggle('capture-paused', !state.captureEnabled);
  $('capture-paused-hint').classList.toggle('hidden', state.captureEnabled);
}

async function syncCaptureEnabled() {
  try {
    await saveConfig({ captureEnabled: state.captureEnabled });
  } catch (err) {
    if (onContextLoss(err)) return;
    throw err;
  }
  try {
    await runtimeSendMessage({ type: 'set-capture-enabled', enabled: state.captureEnabled });
  } catch (_) { /* 后台未就绪时靠 storage 同步 */ }
  renderCaptureToggle();
  renderQueue();
}

async function onFilterApiChange() {
  await persistConnection();
  if (bgPort && state.inspectedTabId != null) {
    bgPort.postMessage({
      type: 'subscribe',
      tabId: state.inspectedTabId,
      filterApiOnly: $('filter-api').checked,
    });
    runtimeSendMessage({
      type: 'set-filter-api',
      tabId: state.inspectedTabId,
      filterApiOnly: $('filter-api').checked,
    }).catch(() => {});
  }
}

/* ---------------- 证据入账 ---------------- */

function headerLinesToMap(raw) {
  const out = {};
  if (!raw) return out;
  for (const line of String(raw).split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!key || key.startsWith(':')) continue;
    if (!out[key]) out[key] = [];
    out[key].push(line.slice(idx + 1).trim());
  }
  return out;
}

/** payload 字段对照 evidence.rs EvidenceImportRequest。 */
function buildEvidencePayload(entry, projectId, note) {
  const reqBody = entry.requestBody || '';
  const respBody = entry.responseBody || '';
  const payload = {
    source: 'browser_extension',
    method: entry.method || 'GET',
    url: entry.url || '',
    status: Number(entry.responseStatus) || 0,
    request_headers: headerLinesToMap(entry.requestHeaders),
    request_body: reqBody,
    response_headers: headerLinesToMap(entry.responseHeaders),
    response_body: respBody,
    truncated: Boolean(
      entry.requestTruncated || entry.responseTruncated ||
      reqBody.endsWith('\n… [truncated]') || respBody.endsWith('\n… [truncated]')),
  };
  if (projectId) payload.project_id = projectId;
  if (note) payload.note = note;
  return payload;
}

async function saveEvidence(entry, baseUrl, projectId, note) {
  const res = await importEvidence(
    baseUrl, state.token, buildEvidencePayload(entry, projectId, note));
  const evidenceId = (res && res.evidence_id) || '';
  if (evidenceId) markDisposition(entry.id, { evidenceId });
  return evidenceId;
}

async function onSaveEvidenceOnly() {
  const entry = selectedEntry();
  if (!entry || entry.isPageContext) return;
  if (!(await ensureAuthReady())) return;
  const cfg = await loadConfig();
  $('btn-save-evidence').disabled = true;
  try {
    const id = await saveEvidence(
      entry, baseUrlFrom(cfg), cfg.lastProjectId || '', '经浏览器扩展捕获入账');
    setStatus(id ? `证据已存入账本 ${id.slice(0, 8)}` : '证据已存入账本', 'ok');
  } catch (err) {
    if (await handleAuthFailure(err)) return;
    setStatus('存入证据失败：' + (err.message || err), 'error');
  } finally {
    updateActionButtons();
  }
}

/* ---------------- 作业记录与结果区 ---------------- */

function createRun(entry, meta) {
  const run = {
    id: 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    title: entry ? entry.title : '未知目标',
    status: 'running',
    meta: meta || '',
    progress: '',
    final: '',
    entry: entry ? Object.assign({}, entry) : null,
    conversationId: '',
  };
  state.runs.unshift(run);
  if (state.runs.length > PANGHU_LIMITS.MAX_RUNS) {
    state.runs.length = PANGHU_LIMITS.MAX_RUNS;
  }
  state.selectedRunId = run.id;
  return run;
}

function renderRuns() {
  const ul = $('run-list');
  ul.innerHTML = '';
  for (const r of state.runs) {
    const li = document.createElement('li');
    li.dataset.id = r.id;
    if (r.id === state.selectedRunId) li.classList.add('selected');
    li.innerHTML =
      `<span class="dot dot-${r.status}"></span>` +
      `<span class="run-body">` +
      `<span class="run-title">${escapeHtml(r.title)}</span>` +
      `<span class="meta">${escapeHtml(r.meta)} · ${RUN_STATUS_LABEL[r.status] || r.status}</span>` +
      `</span>`;
    li.addEventListener('click', () => selectRun(r.id));
    ul.appendChild(li);
  }
  $('runs-empty').classList.toggle('hidden', state.runs.length > 0);
  renderWatch();
  updateActionButtons();
}

function selectRun(id) {
  state.selectedRunId = id;
  $('run-list').querySelectorAll('li').forEach((li) => {
    li.classList.toggle('selected', li.dataset.id === id);
  });
  const r = selectedRun();
  if (!r) return;
  flushOutputNow();
  $('progress').textContent = r.progress;
  refreshFinalView(r.final, { streaming: isStreaming(r.id) });
  if (r.entry) {
    $('view-request').textContent = formatRequestDisplay(r.entry);
    $('view-response').textContent = formatResponseDisplay(r.entry);
  }
}

function isStreaming(runId) {
  if (runId !== activeRunId) return false;
  const r = state.runs.find((x) => x.id === runId);
  return !!(r && r.status === 'running');
}

function truncateProgress(text) {
  const max = PANGHU_LIMITS.MAX_PROGRESS_CHARS;
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n\n…［进度已截断至 ${max} 字］`;
}

function appendToRun(runId, field, text) {
  const r = state.runs.find((x) => x.id === runId);
  if (!r || !text) return;
  if (field === 'progress') r.progress = truncateProgress(r.progress + text);
  else r[field] = (r[field] || '') + text;
  if (runId !== state.selectedRunId) return;
  pendingFlush[field] = runId;
  if (!flushScheduled) {
    flushScheduled = true;
    requestAnimationFrame(flushOutput);
  }
}

function flushOutput() {
  flushScheduled = false;
  const pending = pendingFlush;
  pendingFlush = { progress: null, final: null };
  if (pending.progress === state.selectedRunId) {
    const r = selectedRun();
    if (r) {
      $('progress').textContent = r.progress;
      $('progress').scrollTop = $('progress').scrollHeight;
    }
  }
  if (pending.final === state.selectedRunId) {
    const r = selectedRun();
    if (r) refreshFinalView(r.final, { streaming: isStreaming(r.id) });
  }
}

function flushOutputNow() {
  flushScheduled = false;
  pendingFlush = { progress: null, final: null };
  const r = selectedRun();
  if (r) $('progress').textContent = r.progress;
}

function refreshFinalView(text, options) {
  const streaming = !!(options && options.streaming);
  const raw = $('final-raw');
  const md = $('final-md');
  const value = text || '';

  if (streaming) {
    // 流式期间只增量写纯文本，结论定稿后再渲染 Markdown。
    md.classList.add('hidden');
    raw.classList.remove('hidden');
    if (value.length < finalRenderedLen) {
      raw.textContent = value;
      finalRenderedLen = value.length;
    } else if (value.length > finalRenderedLen) {
      raw.append(document.createTextNode(value.slice(finalRenderedLen)));
      finalRenderedLen = value.length;
      raw.scrollTop = raw.scrollHeight;
    }
    return;
  }

  raw.textContent = value;
  finalRenderedLen = value.length;
  markdownToken += 1;
  const ticket = markdownToken;
  const wantMd = $('render-md').checked && value.trim()
    && value.length <= PANGHU_LIMITS.MAX_MARKDOWN_CHARS;
  if (!wantMd) {
    md.classList.add('hidden');
    raw.classList.remove('hidden');
    if (value.length > PANGHU_LIMITS.MAX_MARKDOWN_CHARS && $('render-md').checked) {
      raw.textContent = value +
        `\n\n…［内容超过 ${PANGHU_LIMITS.MAX_MARKDOWN_CHARS} 字，已跳过 Markdown 渲染］`;
    }
    return;
  }
  const render = () => {
    if (ticket !== markdownToken) return;
    md.srcdoc = markdownToHtml(value);
    md.classList.remove('hidden');
    raw.classList.add('hidden');
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(render, { timeout: 500 });
  } else {
    setTimeout(render, 0);
  }
}

function setRunStatus(runId, status) {
  const r = state.runs.find((x) => x.id === runId);
  if (!r || r.status === status) return;
  r.status = status;
  renderRuns();
  if (runId === state.selectedRunId && status !== 'running') {
    flushOutputNow();
    refreshFinalView(r.final, { streaming: false });
  }
}

/* ---------------- 送入作业 ---------------- */

function fillSelect(select, items, value) {
  select.innerHTML = '';
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.id;
    opt.textContent = item.label;
    select.appendChild(opt);
  }
  select.value = items.some((i) => i.id === value) ? value : (items[0] ? items[0].id : '');
}

async function openSendDialog(entryOverride) {
  const entry = entryOverride || selectedEntry();
  if (!entry) return;
  if (!(await ensureAuthReady())) return;
  const dlg = $('send-dialog');
  state.config = await loadConfig();
  const baseUrl = baseUrlFrom(state.config);

  $('dlg-instruction').value = state.config.lastInstruction || defaultInstruction();
  fillSelect($('dlg-agent'),
    AGENT_MODES.map((m) => ({ id: m.id, label: m.label })),
    state.config.lastAgentMode || 'single');
  fillSelect($('dlg-project'), [{ id: '', label: '正在加载…' }], '');
  fillSelect($('dlg-role'), [{ id: '', label: '正在加载…' }], '');
  dlg.dataset.entryId = entry.id;
  dlg.showModal();

  try {
    const catalog = await fetchCatalogCached(baseUrl, state.token);
    fillSelect($('dlg-project'), catalog.projects, state.config.lastProjectId || '');
    const lastRole = state.config.lastRole === '默认' ? '' : (state.config.lastRole || '');
    fillSelect($('dlg-role'), catalog.roles, lastRole);
  } catch (err) {
    if (await handleAuthFailure(err)) { dlg.close(); return; }
    fillSelect($('dlg-project'), [{ id: '', label: '（加载失败）' }], '');
    fillSelect($('dlg-role'), [{ id: '', label: '默认角色' }], '');
  }
}

async function onSendConfirmed() {
  const entryId = $('send-dialog').dataset.entryId;
  const entry = state.entries.find((x) => x.id === entryId) || selectedEntry();
  if (!entry || !(await ensureAuthReady())) return;

  const instruction = $('dlg-instruction').value.trim() || defaultInstruction();
  const projectId = $('dlg-project').value || '';
  const role = $('dlg-role').value || '';
  const agentMode = $('dlg-agent').value || 'single';
  const roleLabel = $('dlg-role').selectedOptions[0]
    ? $('dlg-role').selectedOptions[0].textContent : (role || '默认角色');

  try {
    await saveConfig({
      lastInstruction: instruction,
      lastProjectId: projectId,
      lastRole: role,
      lastAgentMode: agentMode,
    });
  } catch (err) {
    if (onContextLoss(err)) return;
    throw err;
  }

  const mode = agentModeById(agentMode);
  const run = createRun(entry, `${mode.label} · ${roleLabel}`);
  activeRunId = run.id;
  markDisposition(entry.id, { dispatched: true });
  renderRuns();
  selectRun(run.id);
  finalRenderedLen = 0;
  markdownToken += 1;
  $('progress').textContent = '';
  refreshFinalView('', { streaming: true });

  const baseUrl = baseUrlFrom(await loadConfig());
  let prompt = toPrompt(entry, instruction);
  appendToRun(run.id, 'progress',
    `［目标］${entry.title}\n［服务端］${baseUrl}\n［模式］${mode.label}\n`);
  if (projectId) appendToRun(run.id, 'progress', `［项目］${projectId}\n`);

  if ($('dlg-save-evidence').checked && !entry.isPageContext) {
    try {
      const evidenceId = await saveEvidence(
        entry, baseUrl, projectId, '送入作业时经浏览器扩展入账');
      if (evidenceId) {
        appendToRun(run.id, 'progress', `［证据］${evidenceId}\n`);
        prompt += `\n\n[HTTP Evidence ID: ${evidenceId}]`;
      }
    } catch (err) {
      appendToRun(run.id, 'progress',
        `［证据提醒］存入失败：${err.message || err}\n`);
    }
  }
  appendToRun(run.id, 'progress', '\n');

  try {
    await streamTest(baseUrl, state.token,
      { message: prompt, role, projectId, agentMode },
      {
        setAbortController(ctrl) { activeAbort = ctrl; },
        onEvent(type, message, ev) { handleStreamEvent(run.id, type, message, ev); },
        onDone() {
          appendToRun(run.id, 'progress', '\n［处置完成］\n');
          if (run.status === 'running') setRunStatus(run.id, 'done');
          activeAbort = null;
          activeRunId = null;
          updateActionButtons();
        },
      });
  } catch (err) {
    if (err.name === 'AbortError') {
      appendToRun(run.id, 'progress', '\n［提示］本地流已停止。\n');
      setRunStatus(run.id, 'cancelled');
    } else {
      await handleAuthFailure(err);
      appendToRun(run.id, 'progress', '\n［失败］' + err.message + '\n');
      setRunStatus(run.id, 'error');
    }
    activeAbort = null;
    activeRunId = null;
    updateActionButtons();
  }
}

/** 事件类型对照后端 runtime_routes.rs 的 SSE 映射。 */
function handleStreamEvent(runId, type, message, ev) {
  const debug = $('debug-events').checked;
  const cid = extractConversationId(ev);
  if (cid) {
    const r = state.runs.find((x) => x.id === runId);
    if (r) r.conversationId = cid;
  }
  switch (type) {
    case 'heartbeat':
      break;
    case 'response_delta':
    case 'response':
      if (message) appendToRun(runId, 'final', message);
      break;
    case 'progress':
      if (message) appendToRun(runId, 'progress', message + '\n');
      break;
    case 'tool_call':
    case 'tool_result':
      if (message) appendToRun(runId, 'progress', `［工具］${message}\n`);
      break;
    case 'hitl_interrupt':
      appendToRun(runId, 'progress',
        `\n［人工审核］${message || '工具调用等待人工决定，请到 Web 端安全防护处理。'}\n`);
      break;
    case 'hitl_resumed':
      appendToRun(runId, 'progress', '\n［人工审核］已批准，继续推进。\n');
      break;
    case 'hitl_rejected':
      appendToRun(runId, 'progress', '\n［人工审核］已驳回该工具调用。\n');
      break;
    case 'error':
      appendToRun(runId, 'progress', '\n［失败］' + message + '\n');
      setRunStatus(runId, 'error');
      break;
    case 'cancelled':
      appendToRun(runId, 'progress', '\n［已停止］' + (message || '') + '\n');
      setRunStatus(runId, 'cancelled');
      break;
    case 'timeout':
      appendToRun(runId, 'progress', '\n［超时］' + (message || '作业运行超时。') + '\n');
      setRunStatus(runId, 'error');
      break;
    case 'conversation':
    case 'done':
      break;
    default:
      if (debug && message && !type.endsWith('_stream_delta')) {
        appendToRun(runId, 'progress', `\n［${type}］${message}\n`);
      }
      break;
  }
}

async function onStop() {
  const run = state.runs.find((x) => x.id === (activeRunId || state.selectedRunId));
  if (!run || run.status !== 'running') return;
  if (activeAbort) { activeAbort.abort(); activeAbort = null; }
  setRunStatus(run.id, 'cancelling');
  appendToRun(run.id, 'progress', '\n［提示］已请求停止（本地流 + 服务端取消）。\n');

  const cid = run.conversationId;
  if (!cid || !state.token) {
    if (!cid) {
      appendToRun(run.id, 'progress',
        '［提示］conversationId 尚未就绪，仅停止了本地流。\n');
    }
    setRunStatus(run.id, 'cancelled');
    activeRunId = null;
    updateActionButtons();
    return;
  }
  try {
    const baseUrl = baseUrlFrom(await loadConfig());
    await cancelByConversationId(baseUrl, state.token, cid);
    appendToRun(run.id, 'progress', '［提示］服务端已确认取消。\n');
  } catch (err) {
    appendToRun(run.id, 'progress', '［提示］服务端取消未确认：' + err.message + '\n');
  }
  setRunStatus(run.id, 'cancelled');
  activeRunId = null;
  updateActionButtons();
}

/* ---------------- 其余动作 ---------------- */

async function sendLatestXhr() {
  if (state.inspectedTabId == null) return;
  if (!(await ensureAuthReady())) return;
  const resp = await runtimeSendMessage({
    type: 'get-latest-api',
    tabId: state.inspectedTabId,
  });
  if (resp && resp.entry) {
    if (!state.entries.some((e) => e.id === resp.entry.id)) {
      state.entries.unshift(resp.entry);
      renderQueue();
    }
    selectEntry(resp.entry.id);
    openSendDialog(resp.entry);
  } else {
    setStatus('队列里还没有 XHR/Fetch 捕获', 'warn');
  }
}

async function clearCaptures() {
  if (state.inspectedTabId == null) return;
  await runtimeSendMessage({ type: 'clear-captures', tabId: state.inspectedTabId });
  state.entries = [];
  state.disposition.clear();
  state.selectedEntryId = null;
  renderQueue();
}

function clearAllRuns() {
  state.runs = [];
  state.selectedRunId = null;
  pendingFlush = { progress: null, final: null };
  finalRenderedLen = 0;
  markdownToken += 1;
  renderRuns();
  $('progress').textContent = '';
  refreshFinalView('', { streaming: false });
}

function clearCurrentOutput() {
  pendingFlush = { progress: null, final: null };
  finalRenderedLen = 0;
  markdownToken += 1;
  const r = selectedRun();
  if (r) { r.progress = ''; r.final = ''; }
  $('progress').textContent = '';
  refreshFinalView('', { streaming: false });
}

function onCopyOutput() {
  const activeTab = document.querySelector('.tab.active');
  const tabName = activeTab ? activeTab.dataset.tab : 'output';
  let text = '';
  if (tabName === 'request') text = $('view-request').textContent;
  else if (tabName === 'response') text = $('view-response').textContent;
  else {
    const r = selectedRun();
    text = (r && r.final) ? r.final : $('final-raw').textContent;
  }
  navigator.clipboard.writeText(text || '').catch(() => {});
}

/* ---------------- 初始化与事件绑定 ---------------- */

async function initConfig() {
  try {
    state.config = await loadConfig();
  } catch (err) {
    if (onContextLoss(err)) return;
    throw err;
  }
  state.token = state.config.token || '';
  state.tokenExpiresAt = state.config.tokenExpiresAt || '';
  $('username').value = state.config.username;
  $('host').value = state.config.host;
  $('port').value = state.config.port;
  $('https').checked = state.config.https;
  $('filter-api').checked = state.config.filterApiOnly;
  state.captureEnabled = state.config.captureEnabled !== false;
  $('render-md').checked = state.config.renderMarkdown;
  $('debug-events').checked = state.config.showDebugEvents;

  if (state.token && isTokenExpiredByTime(state.tokenExpiresAt)) {
    await clearAuthSession('会话已过期，请重新校验连接');
  } else {
    refreshAuthStatus();
    if (state.token) {
      startTokenWatch();
      probeTokenOnServer().catch(() => {});
    }
  }
  setConnExpanded(!state.token);
  renderCaptureToggle();
  syncCaptureEnabled().catch(() => {});
  renderQueue();
  renderRuns();
}

function bindEvents() {
  $('btn-validate').addEventListener('click', onValidate);
  $('btn-conn-toggle').addEventListener('click', () => {
    const collapsed = $('watch').classList.contains('watch--conn-collapsed');
    setConnExpanded(collapsed);
  });
  for (const id of ['host', 'port', 'https', 'username', 'password']) {
    $(id).addEventListener(id === 'https' ? 'change' : 'input', () => {
      updateConnSummary();
      if (state.token) {
        clearAuthSession('连接设置已变更，请重新校验连接').catch(onContextLoss);
      }
    });
  }
  $('btn-send').addEventListener('click', () => openSendDialog());
  $('btn-save-evidence').addEventListener('click', onSaveEvidenceOnly);
  $('btn-latest-xhr').addEventListener('click', sendLatestXhr);
  $('btn-stop').addEventListener('click', onStop);
  $('btn-copy').addEventListener('click', onCopyOutput);
  $('btn-clear').addEventListener('click', clearCurrentOutput);
  $('btn-clear-runs').addEventListener('click', clearAllRuns);
  $('btn-clear-captures').addEventListener('click', clearCaptures);
  $('search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderQueue, 150);
  });
  document.querySelectorAll('[data-queue-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.queueFilter = chip.dataset.queueFilter;
      document.querySelectorAll('[data-queue-filter]').forEach((c) => {
        c.classList.toggle('chip--active', c === chip);
      });
      renderQueue();
    });
  });
  $('btn-capture-toggle').addEventListener('click', async () => {
    state.captureEnabled = !state.captureEnabled;
    await syncCaptureEnabled();
  });
  $('filter-api').addEventListener('change', onFilterApiChange);
  $('render-md').addEventListener('change', () => {
    const r = selectedRun();
    refreshFinalView(r ? r.final : $('final-raw').textContent,
      { streaming: r ? isStreaming(r.id) : false });
    persistConnection();
  });
  $('debug-events').addEventListener('change', persistConnection);
  $('send-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    $('send-dialog').close();
    onSendConfirmed();
  });
  $('dlg-cancel').addEventListener('click', () => $('send-dialog').close());

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      $('tab-' + btn.dataset.tab).classList.remove('hidden');
    });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.token) {
      probeTokenOnServer(true).catch(() => {});
    }
  });
  window.addEventListener('focus', () => {
    if (state.token) probeTokenOnServer(true).catch(() => {});
  });
}

bindEvents();
initConfig().then(() => {
  if (extensionAlive()) connectBackground();
  else showContextBanner(true);
});
