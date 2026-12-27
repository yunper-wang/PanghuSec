# PanghuSec Burp Suite Extension

中文说明见：[`README.zh-CN.md`](README.zh-CN.md)

Send HTTP traffic captured in Burp Suite to a PanghuSec backend for
streaming agent testing, and save interesting exchanges into the
PanghuSec evidence ledger — without leaving Burp.

## What it does

- A **PanghuSec** tab in Burp: configure **Host / Port / HTTPS /
  Username / Password**, then click **Validate**. The extension logs in
  (`POST /api/auth/login`) and verifies the token
  (`GET /api/auth/validate`); the token is kept in memory for the Burp
  session only, and changing any connection field or credential clears
  it so you validate again.
- Right-click any HTTP message → **Send to PanghuSec (stream test)**.
  A dialog lets you pick, per request:
  - **Project** (`GET /api/projects`, bound as `projectId` on the new
    conversation),
  - **Role** (`GET /api/roles`),
  - **Agent mode** — Single Agent (`POST /api/agent/stream`) or Deep /
    Plan-Execute / Supervisor (`POST /api/multi-agent/stream` with the
    matching `orchestration` value),
  - the **test instruction** sent ahead of the captured request (and a
    truncated response excerpt). Choices are remembered for the session.
- Output streams back over SSE into a **test history sidebar**
  (searchable by title). Each run keeps a collapsible **Progress** log,
  a **Final Response** pane (raw text, or rendered Markdown once the
  final answer arrives), and the captured **Request / Response** for
  reference. **Copy** copies the visible pane; **Clear Output** /
  **Clear All** tidy up.
- **Stop** aborts the live stream, or — once the server has created the
  session — asks the backend to cancel via `POST /api/agent-loop/cancel`.
- Right-click → **Save to PanghuSec Evidence Ledger** stores the
  request/response pair through `POST /api/evidence/import`
  (`source: burp_suite`), optionally bound to a project with a note,
  and reports the returned evidence ID.

If the agent asks for human approval mid-run (`hitl_interrupt`), the
extension surfaces it in the Progress log; approve or reject in the
PanghuSec web UI.

## Build

Requirements: JDK 11+. The extension has no runtime dependencies —
JSON handling is implemented in-tree, and the Burp Extender API is
provided by Burp at load time.

### Option A: Maven (recommended)

Needs Maven 3.9+ on `PATH`; it fetches the compile-only Burp API from
Maven Central, so no local Burp install is required.

```bash
cd plugins/burp-suite/panghusec-burp-extension
./build-mvn.sh
```

Output: `dist/panghusec-burp-extension.jar`

### Option B: Offline, plain JDK

Copy `burp-extender-api.jar` from your Burp installation into `lib/`,
then:

```bash
cd plugins/burp-suite/panghusec-burp-extension
mkdir -p lib
cp /path/to/burp-extender-api.jar lib/
./build.sh
```

Output: `dist/panghusec-burp-extension.jar`

### Option C: Gradle

```bash
cd plugins/burp-suite/panghusec-burp-extension
gradle jar
```

Output: `build/libs/panghusec-burp-extension.jar`

## Load in Burp Suite

**Extensions → Installed → Add**, extension type **Java**, select the
jar. A **PanghuSec** tab appears in the top bar.

## Usage notes

- Default target is `https://127.0.0.1:8080` (**HTTPS** checked).
  PanghuSec local deployments typically use a self-signed certificate,
  so the extension trusts certificates automatically **for its own
  connections only** (Burp's and other extensions' TLS behavior is
  untouched). That means this channel does not protect against
  man-in-the-middle attacks — point it only at PanghuSec instances you
  control (local machine or trusted LAN). Uncheck **HTTPS** only for a
  plain-HTTP deployment.
- Sign in with the same username/password as the PanghuSec web UI.
  Username defaults to `admin`; the password is never persisted, and
  entering `username:password` in the Password field does not work.
- Multi-agent modes require the backend's multi-agent feature to be
  enabled; otherwise the stream returns the backend's error message.
- Validate is capped at roughly 10 seconds; **Cancel**/**Stop** aborts
  it immediately.

## Tests

From the repository root:

```bash
bash scripts/test-plugin-auth.sh
```

Requires Node.js and JDK 11+. It runs the browser-extension auth tests
plus this extension's `burp.AuthRegressionTest` against local HTTP
fixtures (login/validate flow, username rules, credential escaping,
account-switch token invalidation, JSON/Markdown helpers). The script
downloads the compile-only Burp API jar; set `BURP_API_JAR` to an
existing jar for offline runs.

## Source layout

All classes live in the `burp` package (Burp's legacy loader requires
`burp.BurpExtender`); the rest follow PanghuSec naming:

| File | Responsibility |
| --- | --- |
| `BurpExtender.java` | Entry point: tab + context menus, SSE event dispatch |
| `PanghuSecPanel.java` | The PanghuSec tab UI and per-run history |
| `PanghuSecApiClient.java` | Backend API calls (auth, catalogs, SSE stream, cancel, evidence) |
| `SendRequestDialog.java` | Per-request project/role/mode/instruction dialog |
| `CapturedMessageText.java` | Captured message → instruction text / evidence fields |
| `JsonLite.java` | Dependency-free JSON reader/writer |
| `MarkdownHtml.java` | Markdown subset → HTML for the final-response pane |
| `PanghuSecTls.java` | Connections to PanghuSec (self-signed friendly, per-connection) |
