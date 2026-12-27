chrome.action.setBadgeText({ text: '' });

async function renderPopup() {
  const verEl = document.getElementById('version');
  if (verEl && chrome.runtime && chrome.runtime.getManifest) {
    verEl.textContent = 'v' + chrome.runtime.getManifest().version;
  }

  const statusEl = document.getElementById('conn-status');
  if (!statusEl || typeof loadConfig !== 'function') return;

  try {
    const cfg = await loadConfig();
    const endpoint = baseUrlFrom(cfg);
    if (!cfg.token) {
      statusEl.className = 'conn-status conn-status--idle';
      statusEl.textContent = `未校验 · ${endpoint}`;
      return;
    }
    if (isTokenExpiredByTime(cfg.tokenExpiresAt)) {
      statusEl.className = 'conn-status conn-status--idle';
      statusEl.textContent = `会话已过期 · ${endpoint}`;
      return;
    }

    try {
      await validateTokenSession(endpoint, cfg.token);
      statusEl.className = 'conn-status conn-status--ok';
      statusEl.textContent = `${formatTokenExpiryHint(cfg.tokenExpiresAt)} · ${endpoint}`;
    } catch (err) {
      if (isAuthHttpStatus(err.status)) {
        statusEl.className = 'conn-status conn-status--idle';
        statusEl.textContent = `服务端已重启或令牌失效 · ${endpoint}`;
      } else if (isNetworkFetchError(err)) {
        statusEl.className = 'conn-status conn-status--idle';
        statusEl.textContent = `无法连接服务端 · ${endpoint}`;
      } else {
        statusEl.className = 'conn-status conn-status--idle';
        statusEl.textContent = `校验失败 · ${endpoint}`;
      }
    }
  } catch (_) {
    statusEl.className = 'conn-status conn-status--idle';
    statusEl.textContent = '无法读取配置';
  }
}

renderPopup().catch(() => {});
