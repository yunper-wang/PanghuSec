/* global chrome */

const STORAGE_KEYS = {
  username: 'panghusec-username',
  host: 'panghusec-host',
  port: 'panghusec-port',
  https: 'panghusec-https',
  lastProjectId: 'panghusec-last-project',
  lastRole: 'panghusec-last-role',
  lastAgentMode: 'panghusec-last-agent-mode',
  lastInstruction: 'panghusec-last-instruction',
  filterApiOnly: 'panghusec-filter-api-only',
  captureEnabled: 'panghusec-capture-enabled',
  renderMarkdown: 'panghusec-render-markdown',
  showDebugEvents: 'panghusec-show-debug',
};

const SESSION_TOKEN_KEY = 'panghusec-token';

// disposition: exempt-guard（#672 §7 明文登记，禁止拼接藏匿）。
// 改名前旧版令牌键：只删不读，防止存量令牌在 session/local
// 存储中无限期残留（#659 安全返工）。复审条件：下一大版本评估移除。
const LEGACY_TOKEN_KEYS = [
  'csai_token',
  'csai_token_expires_at',
];

function storageRemove(store, keys) {
  return new Promise((resolve, reject) => {
    try {
      if (!extensionContextAlive()) {
        reject(extensionContextError());
        return;
      }
      store.remove(keys, () => {
        if (rejectLastError(reject)) return;
        resolve();
      });
    } catch (err) {
      reject(normalizeStorageError(err));
    }
  });
}

// M5 埋点：旧键实际存在才计数+弃用日志（只查键存在性，值不读不记）。
// 计数位置：globalThis.__panghusecLegacyContractHits[surface]，供 M6 报表读取；
// 日志格式统一 M6：PANGHU_DEPRECATION v=1 item=legacy-extension-token-purge。
function recordLegacyContractHit(surface, action) {
  const hits = globalThis.__panghusecLegacyContractHits
    || (globalThis.__panghusecLegacyContractHits = {});
  hits[surface] = (hits[surface] || 0) + 1;
  if (typeof console !== 'undefined') {
    console.info(`PANGHU_DEPRECATION v=1 ts=${Math.floor(Date.now() / 1000)} item=legacy-extension-token-purge detail=${action}`);
  }
}

function storageHasAny(store, keys) {
  return new Promise((resolve) => {
    try {
      store.get(keys, (data) => {
        resolve(!!data && keys.some((key) => Object.prototype.hasOwnProperty.call(data, key)));
      });
    } catch (_) {
      resolve(false);
    }
  });
}

async function purgeLegacyTokenKeys() {
  const sessionStore = chrome.storage.session || chrome.storage.local;
  const stores = sessionStore === chrome.storage.local
    ? [chrome.storage.local]
    : [chrome.storage.local, sessionStore];
  for (const store of stores) {
    if (await storageHasAny(store, LEGACY_TOKEN_KEYS)) {
      recordLegacyContractHit('extension_token_storage_key', 'purge');
    }
    await storageRemove(store, LEGACY_TOKEN_KEYS);
  }
}

const DEFAULTS = {
  username: 'admin',
  host: '127.0.0.1',
  port: '8080',
  https: true,
  lastInstruction: PANGHU_DEFAULT_INSTRUCTION,
  filterApiOnly: true,
  captureEnabled: true,
  renderMarkdown: true,
  showDebugEvents: false,
};

function extensionContextAlive() {
  try {
    return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch (_) {
    return false;
  }
}

function extensionContextError() {
  const err = new Error('Extension context invalidated');
  err.name = 'ExtensionContextError';
  err.contextInvalidated = true;
  return err;
}

function isExtensionContextError(err) {
  if (!err) return false;
  if (err.contextInvalidated || err.name === 'ExtensionContextError') return true;
  return /extension context invalidated/i.test(String(err.message || err));
}

function normalizeStorageError(err) {
  if (isExtensionContextError(err)) return extensionContextError();
  return err instanceof Error ? err : new Error(String(err));
}

function rejectLastError(reject) {
  const msg = chrome.runtime.lastError && chrome.runtime.lastError.message;
  if (!msg) return false;
  reject(/invalidated/i.test(msg) ? extensionContextError() : new Error(msg));
  return true;
}

function localGet(keys) {
  return new Promise((resolve, reject) => {
    try {
      if (!extensionContextAlive()) {
        reject(extensionContextError());
        return;
      }
      chrome.storage.local.get(keys, (data) => {
        if (rejectLastError(reject)) return;
        resolve(data);
      });
    } catch (err) {
      reject(normalizeStorageError(err));
    }
  });
}

function localSet(obj) {
  return new Promise((resolve, reject) => {
    try {
      if (!extensionContextAlive()) {
        reject(extensionContextError());
        return;
      }
      chrome.storage.local.set(obj, () => {
        if (rejectLastError(reject)) return;
        resolve();
      });
    } catch (err) {
      reject(normalizeStorageError(err));
    }
  });
}

function sessionGet(keys) {
  return new Promise((resolve, reject) => {
    try {
      if (!extensionContextAlive()) {
        reject(extensionContextError());
        return;
      }
      const store = chrome.storage.session || chrome.storage.local;
      store.get(keys, (data) => {
        if (rejectLastError(reject)) return;
        resolve(data);
      });
    } catch (err) {
      reject(normalizeStorageError(err));
    }
  });
}

function sessionSet(obj) {
  return new Promise((resolve, reject) => {
    try {
      if (!extensionContextAlive()) {
        reject(extensionContextError());
        return;
      }
      const store = chrome.storage.session || chrome.storage.local;
      store.set(obj, () => {
        if (rejectLastError(reject)) return;
        resolve();
      });
    } catch (err) {
      reject(normalizeStorageError(err));
    }
  });
}

async function loadConfig() {
  await purgeLegacyTokenKeys();
  const data = await localGet(Object.values(STORAGE_KEYS));
  const sess = await sessionGet([SESSION_TOKEN_KEY, SESSION_TOKEN_EXPIRY_KEY]);
  return {
    username: data[STORAGE_KEYS.username] ?? DEFAULTS.username,
    host: data[STORAGE_KEYS.host] || DEFAULTS.host,
    port: data[STORAGE_KEYS.port] || DEFAULTS.port,
    https: data[STORAGE_KEYS.https] !== false,
    token: sess[SESSION_TOKEN_KEY] || '',
    tokenExpiresAt: sess[SESSION_TOKEN_EXPIRY_KEY] || '',
    lastProjectId: data[STORAGE_KEYS.lastProjectId] || '',
    lastRole: data[STORAGE_KEYS.lastRole] || '',
    lastAgentMode: data[STORAGE_KEYS.lastAgentMode] || 'single',
    lastInstruction: data[STORAGE_KEYS.lastInstruction] || DEFAULTS.lastInstruction,
    filterApiOnly: data[STORAGE_KEYS.filterApiOnly] !== false,
    captureEnabled: data[STORAGE_KEYS.captureEnabled] !== false,
    renderMarkdown: data[STORAGE_KEYS.renderMarkdown] !== false,
    showDebugEvents: data[STORAGE_KEYS.showDebugEvents] === true,
  };
}

async function saveConfig(partial) {
  await purgeLegacyTokenKeys();
  const localMap = {};
  if (partial.username != null) localMap[STORAGE_KEYS.username] = partial.username;
  if (partial.host != null) localMap[STORAGE_KEYS.host] = partial.host;
  if (partial.port != null) localMap[STORAGE_KEYS.port] = partial.port;
  if (partial.https != null) localMap[STORAGE_KEYS.https] = partial.https;
  if (partial.lastProjectId != null) localMap[STORAGE_KEYS.lastProjectId] = partial.lastProjectId;
  if (partial.lastRole != null) localMap[STORAGE_KEYS.lastRole] = partial.lastRole;
  if (partial.lastAgentMode != null) localMap[STORAGE_KEYS.lastAgentMode] = partial.lastAgentMode;
  if (partial.lastInstruction != null) localMap[STORAGE_KEYS.lastInstruction] = partial.lastInstruction;
  if (partial.filterApiOnly != null) localMap[STORAGE_KEYS.filterApiOnly] = partial.filterApiOnly;
  if (partial.captureEnabled != null) localMap[STORAGE_KEYS.captureEnabled] = partial.captureEnabled;
  if (partial.renderMarkdown != null) localMap[STORAGE_KEYS.renderMarkdown] = partial.renderMarkdown;
  if (partial.showDebugEvents != null) localMap[STORAGE_KEYS.showDebugEvents] = partial.showDebugEvents;
  if (Object.keys(localMap).length) await localSet(localMap);
  const sessionMap = {};
  if (partial.token != null) sessionMap[SESSION_TOKEN_KEY] = partial.token;
  if (partial.tokenExpiresAt != null) sessionMap[SESSION_TOKEN_EXPIRY_KEY] = partial.tokenExpiresAt;
  if (Object.keys(sessionMap).length) await sessionSet(sessionMap);
}

function baseUrlFrom(cfg) {
  const scheme = cfg.https ? 'https' : 'http';
  return `${scheme}://${cfg.host}:${cfg.port}`;
}

/**
 * Request optional host permission for the configured PanghuSec origin.
 *
 * Keep chrome.permissions.request() synchronous with the caller's click event.
 * Awaiting permissions.contains() first can consume Chrome's transient user
 * activation and make the request fail without showing a permission prompt.
 */
function ensureHostPermission(baseUrl) {
  if (!extensionContextAlive()) throw extensionContextError();
  if (!chrome.permissions || !chrome.permissions.request) return Promise.resolve();
  let origin;
  try {
    origin = new URL(baseUrl).origin + '/*';
  } catch (_) {
    throw new Error('Invalid Host/Port');
  }

  // Do not add an await before this call. Chrome requires a user gesture for
  // optional permission requests. Requesting an already granted origin is
  // idempotent and resolves true without prompting again.
  return chrome.permissions.request({ origins: [origin] }).then((granted) => {
    if (granted) return;
    const err = new Error(`Allow extension access to ${new URL(baseUrl).origin} to continue`);
    err.code = 'HOST_PERMISSION_DENIED';
    throw err;
  });
}
