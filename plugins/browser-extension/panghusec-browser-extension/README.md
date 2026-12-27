## PanghuSec Browser Extension

**Version 0.4.0** — Full docs: **README.zh-CN.md**

Chromium DevTools extension built as a watchtower disposition queue （守望台处置队列）: captured HTTP traffic lands in 待你处置 (awaiting disposition), then goes into a PanghuSec job （送入作业） and/or the evidence ledger （存入证据）. UI wording follows the web watchtower （今日值守 / 待你处置）.

### Quick install

1. `chrome://extensions/` → Developer mode → **Load unpacked**
2. Select `plugins/browser-extension/panghusec-browser-extension/`
3. Open target page → **F12** → **PanghuSec** tab → **校验连接** (validate connection)
4. Pick a queue item → **送入作业** (send to job) → read **处置结果** (progress + conclusion)

### RBAC login

Fill in 主机 / 端口 / HTTPS and the same 用户名 / 密码 used in the web UI, then click 校验连接. Username defaults to `admin`; custom accounts use their own username. The username is saved locally; the password is not persisted. Changing connection settings or credentials clears the cached token and requires Validate again.

If the server reports a missing username and the panel only has Password, reload the updated extension at `chrome://extensions/`, then close and reopen DevTools. Do not enter `username:password` in Password.

### Popup vs DevTools panel

| Location | Purpose |
|----------|---------|
| **DevTools panel** | Watchtower header, disposition queue, job records, results (primary UI) |
| **Extension popup** | Read-only connection status + version + guide |

### Key features

- **Disposition queue** — each capture is 待处置 until dispatched to a job （已送作业） and/or saved as evidence （已存证据）; filter chips + search; header counts are derived from the real queue/runs
- **Capture toggle**: **● 捕获中** / **○ 已暂停** — pause stops `getContent` and list updates; existing queue items still work
- **Collapsible connection area** — collapses to `https://host:port` after validation
- **HTTP/1.1 normalization** — raw HAR stored; display and AI prompt strip HTTP/2 pseudo-headers (`:method`, etc.)
- **作业记录** job records (50 runs) + **待你处置** queue (200 captures/tab, XHR/Fetch filter)
- **SSE streaming** — Progress capped at 512KB; Final uncapped for active run
- **Deferred Markdown** — plain text while streaming; render after done; skip above 100KB
- **Stop** — abort local stream + server cancel via `conversationId`
- **最近 XHR**, **复制**, project/role/mode send dialog （单智能体 / 深度探索 / 计划执行 / 监督协作）
- Session token with **expires_at** tracking, 30s server probe, restart/unreachable detection

### Data limits (no unbounded growth)

| Data | Limit | Storage |
|------|-------|---------|
| Captures | 200 / tab | In-memory |
| Tabs tracked | 20 | In-memory |
| Test runs | 50 | Panel memory |
| Config / token | Small | `chrome.storage` |

Closing DevTools clears panel data. Closing the browser invalidates the session token.

### Performance

- **DevTools closed** → zero impact on page load
- **Capture paused** → near-zero overhead
- **Capturing + XHR only** → light overhead on matching requests only

### Troubleshooting

After reloading the extension, close DevTools completely and reopen (F12) if you see `chrome.runtime.connect` errors — the old panel context is invalidated.

If Validate reports `cross-origin request denied`, upgrade and restart the PanghuSec server. Current versions recognize valid Chrome/Edge extension origins automatically, so no extension ID or CORS configuration is required. The browser requests access only to the configured server origin on the first Validate, directly from the Validate click so Chromium can reliably show the optional-permission prompt.

### Package

```bash
bash package.sh
# → dist/panghusec-browser-extension.zip
```

### Layout

```text
manifest.json
background/service-worker.js
devtools.js
panel/          # main UI
popup/          # read-only status
lib/            # api, storage, capture, http-normalize, markdown, …
icons/
package.sh
```

### Authentication regression tests

From the repository root, run `bash scripts/test-plugin-auth.sh` (Node.js and JDK 11+). This tests both clients against local HTTP fixtures, username validation, credential escaping, settings migration, and Burp account-switch invalidation. The script downloads the compile-only Burp API; set `BURP_API_JAR` to an existing JAR for offline use.
