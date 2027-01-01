<div align="center">
  <img src="images/logo.png" alt="PanghuSec" width="144">
  <h1>PanghuSec</h1>
  <p><strong>胖虎安全 · A high-performance security Agent platform written in Rust.</strong></p>
  <p><a href="README_CN.md">中文</a> · <strong>English</strong></p>
</div>

PanghuSec is a self-hosted, high-performance security Agent platform: a Rust-native backend (`panghusec-server`), a Rust agent runtime, and a React 19 single-page frontend in one SQLite-backed application. It brings interactive security chat, goal-driven deep assessments, batch task queues, project assets, vulnerability records, evidence capture, tool governance, and operational tooling together with verifiable execution evidence.

**Why PanghuSec**

- **Lightweight**: ~33 MB idle memory for the Rust server; no JVM/Node runtime in production.
- **Skill system**: packaged Skills, roles, YAML tool recipes and sub-agents you can extend from the Web UI.
- **One-command Docker deployment**: `docker compose up -d` pulls the published `slim` image for amd64/arm64 (`ghcr.io/yunper-wang/panghusec:slim`); the `kali` full-tooling flavor is built locally (`PANGHU_DOCKER_TARGET=kali docker compose up -d --build`) until its prebuilt image is published.
- **Tested in CI**: Rust workspace tests, frontend unit tests, an API contract audit (`audit:api`), and plugin-auth checks run in GitHub Actions workflows in this repository.

PanghuSec（胖虎安全）is an independent Rust security-operations platform maintained by the PanghuSec team. Configuration uses `PANGHU_*` environment variables; encrypted backups use the `.panghu-backup` format.

## Screenshots

| Dashboard | Dashboard (dark) |
| :---: | :---: |
| ![Dashboard](images/dashboard.png) | ![Dashboard (dark)](images/dark.png) |

## Highlights

- **Rust agent runtime**: OpenAI-compatible, DeepSeek, Anthropic, and echo providers with streaming, tool-calling loops, context compaction, cancellation and steering, HITL approvals, JSON Schema validation, YAML tool recipes, subagents, workflows, missions, and Run persistence/recovery.
- **Multi-agent coordination**: `deep`, `plan_execute`, and `supervisor` modes with real `subagent`, `write_todos` / `Task*`, `transfer`, and `exit` tools. Plan Board, transfer state, and terminal exits are persisted per conversation and enforced by runtime gates.
- **Security workbench**: projects, assets, vulnerabilities, evidence, attack chains, ASM tasks, C2 listeners/sessions/tasks, WebShell management, knowledge base, skills, roles, agents, MCP federation, Plugin Hub, and chat bots.
- **Governance and operations**: RBAC with per-permission scopes, audit logs, token monitoring, scope discipline, tool call guards, encrypted backup/restore, system update with rollback, storage cleanup, and Prometheus metrics.
- **React 19 frontend**: Vite-built SPA using a small in-repo component layer and Cytoscape graphs. Domain pages are grouped into focused workspaces with deep links, permission-aware tabs, and shared drawers/tables.

## Feature Modules

| Module | Capabilities |
| --- | --- |
| Chat and Agent Runtime | Single-agent, Deep, Plan-Execute, and Supervisor modes; SSE/NDJSON streaming; cancel, steering, approvals, tool calls and results; session persistence and recovery |
| Deep Assessments | Goals, acceptance criteria, exploration graph, intent queue, operator Q&A, pause/resume/reopen/archive, step dependencies, deadlock diagnosis, and receipt checks |
| Batch Tasks | Task queue, subtasks, concurrency control, pause/resume/rerun, Cron schedules, and execution records |
| Projects and Assets | Projects, project facts, evidence links, asset library, bulk import/update/delete, and scope discipline |
| Vulnerabilities and Evidence | Vulnerability CRUD, filters and stats, verification levels, retesting, evidence request/import/export, and conversation/project links |
| Attack Chain | Nodes and edges built from real tool executions, evidence, and vulnerabilities; cache, replay, and permission-filtered views |
| ASM | Resource management, task create/sync/stop, continuation, result sync, screenshots, and asset/vulnerability imports |
| C2 | HTTP/HTTPS/WebSocket/TCP listeners, sessions, tasks, events, profiles, file transfer, native Rust payload builds, and runtime watchdog |
| WebShell | Connection CRUD, connection tests, command history, file read/write, and multi-encoding output decoding |
| MCP | External MCP config, HTTP/SSE/stdio tool discovery, start/stop, SHA-256 tool-catalog trust baseline, and drift detection |
| Knowledge Base | Markdown files plus SQLite dual-write, category pagination, keyword/local vector search, directory scan, index rebuild, and search logs |
| Skills and Roles | Role YAML, Markdown Agent front matter, Skills package create/update/delete, file tree, and file read/write |
| Workflows | Workflow definition CRUD, DAG/node validation, Dry Run, draft generation, run details, node replay, and approval resume |
| HITL and Tool Guard | Conversation-level approval policy, global defaults, bypass allowlist, approval logs, regex blocking, argument/URL encoding checks, and version control |
| Plugin Hub | Plugin catalog, manifest validation, install/upgrade/start/stop/uninstall, runtime lease, data snapshot rollback, health checks, Embed proxy, and LLM gateway |
| Bots | Single-use bind codes, WeChat iLink, WeCom, Telegram, Slack Socket Mode, Discord Gateway, DingTalk Stream, Feishu Long Connection, and QQ official bot Gateway |
| Notifications | Aggregate HITL, vulnerability, failed tool execution, and C2 online events; filter by permission and resource scope; persist read state |
| Backup and Updates | `PANGHUB1` encrypted backup, manifest and per-file SHA-256 checks; Git update, Rust release build, atomic replacement, and rollback |
| RBAC and Audit | Users, roles, resource assignments, per-permission scopes, login failure limits, session revocation, audit logs, token usage, and Prometheus metrics |

## Architecture

| Component | Responsibility |
| --- | --- |
| `rust/crates/panghusec-server` | HTTP/SSE/NDJSON APIs, SQLite schema and migrations, RBAC, runtime execution, scheduler workers, Plugin Hub, C2/ASM/WebShell, updates, backup, and static frontend serving |
| `rust/crates/agent-runtime` | Run state machine, tool loop, compaction, steering, evidence ledger, missions, subagents, coordination state machines, and workflows |
| `rust/crates/agent-provider` | OpenAI-compatible, DeepSeek, Anthropic, and echo providers with streaming events, retries, and failover |
| `rust/crates/agent-tools`, `agent-builtin-tools`, `agent-tool-recipes` | Tool registry, workspace-bounded built-ins, YAML security tool recipes, HITL, and execution receipts |
| `rust/crates/agent-host` | Optional stdio JSONL and HTTP host for embedding the runtime |
| `web/frontend` | React 19 + Vite source; builds into `web/static/app` |
| `data/`, `config.yaml` | SQLite databases and YAML configuration |

### Repository Layout

```text
PanghuSec/
├── rust/
│   └── crates/
│       ├── panghusec-server/          # Product backend service
│       ├── agent-runtime/        # Agent state machine and coordination
│       ├── agent-provider/       # Model providers
│       ├── agent-tools/          # Tool registry and approvals
│       ├── agent-builtin-tools/  # Workspace-bounded built-in tools
│       ├── agent-tool-recipes/   # YAML tool recipes
│       ├── agent-session/        # Session storage
│       ├── agent-host/           # Embedding host
│       └── agent-core/           # Shared types
├── web/
│   ├── frontend/                 # React 19 + Vite source
│   └── static/app/               # Prebuilt static assets
├── agents/                       # Agent prompts
├── roles/                        # Role configuration
├── skills/                       # Skill packages
├── tools/                        # Tool recipes
├── docs/                         # Bilingual documentation
├── scripts/                      # Build and acceptance scripts
├── plugins/                      # Browser and Burp extensions
├── config.example.yaml           # Configuration template
├── run.sh                        # Startup script
├── upgrade.sh                    # Upgrade script
├── Dockerfile
└── docker-compose.yml
```

## Quick Start

### Requirements

| Dependency | Requirement | Purpose |
| --- | --- | --- |
| Rust | Stable toolchain | Build and run `panghusec-server` and the agent runtime |
| Node.js + npm | Node.js 22+ | Rebuild the frontend (prebuilt assets are included) |
| Python | 3.10+ with `venv` | Local security tool dependencies |
| Git | On `PATH` | Source checkout and in-app system updates |

You also need a model channel that supports tool calling, plus any local security tools or external MCP servers your tasks require. The repository ships tool recipes, not the third-party security binaries themselves.

### Start Locally

```bash
cp config.example.yaml config.yaml
bash run.sh --http
```

`run.sh` builds the Rust release binary, prepares the Python virtual environment, and starts the server. Plain HTTP is selected with `--http`; without it, the server uses HTTPS with a persistent local self-signed certificate when no certificate is configured. The default port is `8080`; the actual URL and initial `admin` password are printed in the terminal.

Manual build:

```bash
cargo build --release --manifest-path rust/Cargo.toml -p panghusec-server
./rust/target/release/panghusec-server --config config.yaml --http
```

Note the defaults differ by entry point: `run.sh` and Docker (via `config.example.yaml`) enable HTTPS with a persistent self-signed certificate, but the bare binary defaults to plain HTTP unless you pass `--https`, set `PANGHU_HTTPS=true`, or enable `tls_enabled`/`tls_auto_self_sign` (or a certificate pair) in the config. Serving on a non-loopback address prints a startup warning (HTTPS included); with plain HTTP the admin password and session tokens would also cross the network in clear text.

Frontend rebuild:

```bash
cd web/frontend
npm ci
npm run build
```

The build writes static assets to `web/static/app`, which `panghusec-server` serves directly.

### Docker Compose

```bash
docker compose pull && docker compose up -d   # published slim image, no local build
```

Then open **https://127.0.0.1:8080/** and log in as `admin` with the initial
password `Admin@123`. The first login forces a password change before the
platform can be used (unless `PANGHU_ADMIN_PASSWORD` was set for the initial
account). `--reset-admin-password` also resets to `Admin@123` with the same
forced change. The default certificate is self-signed, so
the browser shows a privacy warning first: choose **Advanced → Proceed to
127.0.0.1** once, otherwise the login request is blocked by the certificate.
If `docker compose` is not recognised (no Compose plugin, common with Colima),
install it (`brew install docker-compose` on macOS) and use `docker-compose`
in place of `docker compose`. Container plugins from the capability market work out of the box:
the compose file mounts the Docker socket by default and the image
bundles the Docker CLI + Compose plugin, so one-click install just
works. Socket access is effectively host-root equivalent -- only
install trusted plugins; to disable, delete the socket line from
`docker-compose.yml` and recreate (`docker compose up -d`).

The compose file defaults to the published `slim` image (`ghcr.io/yunper-wang/panghusec:slim`); `docker compose up -d --build` builds locally instead, and `PANGHU_DOCKER_TARGET=kali` selects the full-tooling local build (no prebuilt kali image is published yet). To use a different prebuilt image, set `PANGHU_IMAGE` in `.env` and run `docker compose pull && docker compose up -d`. Storage is bound automatically via Docker named volumes (no manual setup), with a 10GB soft quota configurable via `PANGHU_STORAGE_QUOTA_GB` (`0` = unlimited). Set `PANGHU_HTTP=true` when TLS is terminated by a reverse proxy.

The console port is published on **127.0.0.1 only by default**, so copying the compose file onto a cloud host does not expose it to the LAN or the public internet. To expose it deliberately, set `PANGHU_BIND_HOST=0.0.0.0` in `.env` — then change the initial admin password first and put it behind a TLS reverse proxy with a firewall/allowlist (the default Docker socket mount is host-root equivalent). A non-loopback bind prints a startup warning, HTTPS included.

## Configuration

Use [`config.example.yaml`](config.example.yaml) as the reference. Main sections:

| Section | Purpose |
| --- | --- |
| `server` | Bind address, port, TLS certificate, HTTP-to-HTTPS redirect, static directory |
| `database` | SQLite database path |
| `auth` | Session lifetime, initial admin, and login policy |
| `ai.channels` / `ai.default_channel` | Model providers, base URLs, API keys, and default model |
| `openai` | Legacy OpenAI-compatible configuration entry |
| `agent` | Max iterations, task timeout, workspace root, shell/network tool switches |
| `security` | Tool directory, command policy, sandbox, and execution limits |
| `mcp` | Built-in MCP service and external MCP configuration |
| `knowledge` | Knowledge base enablement, storage paths, and retrieval settings |
| `update` | System update repository and build settings |

API keys and tokens stay in server-side configuration or environment variables. Model channels can also be configured under **Settings → Model Channels and Connection Tests**.

## Agent Runtime

The runtime owns the built-in tool registry and YAML tool recipes. Default built-ins are `read_file`, `write_file`, `list_files`, and `grep`, all bounded by `agent.workspace_root_dir` with path traversal and symlink escape protection. `shell` and `http_fetch` are disabled by default and must be enabled explicitly.

- **Providers**: OpenAI-compatible, DeepSeek, Anthropic, and echo; streaming text, reasoning, tool-call deltas, usage events, timeouts, retries, and `fallback_models` failover.
- **Tool safety**: incremental argument assembly and JSON validation, concurrent execution, cancellation, idempotent execution receipts, output isolation and spill files, and input/output JSON Schema validation.
- **Context and recovery**: sliding-window or model-summary compaction, orphan Tool message cleanup, step-budget wrap-up, atomic `native-session.json` persistence, and interrupted-run recovery.
- **HITL and evidence**: approval policy, approval timeout, persisted `hitl_interrupts`, tool evidence ledger, independent Reviewer Missions, and checkpoints.
- **Multi-agent coordination**:
  - `subagent`: isolated child Run inheriting the parent's active model and allowlisted tools with bounded recursion.
  - `write_todos` / `TaskCreate` / `TaskGet` / `TaskUpdate` / `TaskList`: operate on a per-conversation persisted Plan Board enforcing at most one `in_progress`, existing dependencies, acyclic graphs, and Run isolation.
  - `transfer`: available only to the `supervisor` root Run; invokes a real child agent and persists `running → completed/failed`.
  - `exit`: the only completion exit for `plan_execute` / `supervisor`; incomplete plans, running transfers, stale `planRevision`, or duplicate exits are rejected.
  - A role's YAML `tools` allowlist must explicitly permit required control tools; subagents do not inherit control tools.
- **Workflows**: sequential steps and `depends_on` DAGs, missing-dependency and cycle detection, topological parallel waves, template variables, and approval resume.

## Frontend Development

The frontend lives in `web/frontend` and uses React 19, Vite, and Cytoscape:

```bash
cd web/frontend
npm ci
npm run dev       # local development
npm run build     # builds into web/static/app
npm run audit:api # checks frontend calls against Rust routes
npm run test:unit
npm run test:ui
```

`npm run audit:api` treats the Rust `Router::route` as the source of truth and checks frontend API calls against the backend contract.

The frontend uses one unified layout system across all 21 pages: 44px content padding, 24/16px spacing tiers, 18px-radius cards with 28px padding, 64px list rows, 42px controls, a single-layer page header (no stacked cards), and a frameless chat canvas whose message column and composer share a 1000px width. Misalignment/overlap is regression-tested by `tests/overlap-audit.spec.mjs` (21 pages × 1440/1024/390).

> **Change rule**: every change to this repository must update the README (both `README.md` and `README_CN.md`) in the same PR.

## Documentation

| Topic | Link |
| --- | --- |
| Documentation index | [English](docs/en-US/README.md) · [中文](docs/zh-CN/README.md) |
| Rust runtime and backend details | [`rust/README.md`](rust/README.md) |
| Agent runtime | [English](docs/en-US/agent-runtime.md) · [中文](docs/zh-CN/agent-runtime.md) |
| Multi-agent coordination | [English](docs/en-US/multi-agent-runtime.md) · [中文](docs/zh-CN/multi-agent-runtime.md) |
| Deployment | [English](docs/en-US/deployment.md) · [中文](docs/zh-CN/deployment.md) |
| Configuration | [English](docs/en-US/configuration.md) · [中文](docs/zh-CN/configuration.md) |
| API reference | [English](docs/en-US/api-reference.md) · [中文](docs/zh-CN/api-reference.md) |
| Security model | [English](docs/en-US/security-model.md) · [中文](docs/zh-CN/security-model.md) |
| Testing | [English](docs/en-US/testing.md) · [中文](docs/zh-CN/testing.md) |

## Testing and Quality Gates

```bash
cd rust
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets
```

```bash
cd web/frontend
npm run build
npm run audit:api
npm run test:unit
npm run test:ui
```

Two ignored C2 tests compile and run a real native beacon:

```bash
cd rust
cargo test -p panghusec-server --lib c2::tests::native_beacon_template_compiles_for_the_host --locked -- --ignored --nocapture
cargo test -p panghusec-server --test server_api native_rust_beacon_runs_real_encrypted_http_task --locked -- --ignored --nocapture
```

`scripts/run-production-acceptance.sh` wraps the local acceptance checks and supports a `--live` mode for a deployed instance.

## Operations and Troubleshooting

- **Self-signed HTTPS**: browser certificate warnings are expected for a local self-signed certificate. Use a trusted certificate or terminate TLS at a reverse proxy in production.
- **Model request failures**: `provider transport error` and `error decoding response body` usually indicate an unreachable model gateway, proxy issue, malformed response, or timeout. Check Base URL, API key, model name, and connectivity under **Settings → Model Channels and Connection Tests**.
- **System updates**: the updater pulls the Git repository configured in `update.repo`, builds a Rust release binary, atomically replaces the running binary, and keeps the previous binary for rollback. It does not manage systemd, supervisor, or container orchestration.
- **Backup restore**: `PANGHUB1` export and manifest checks are online; restoration is offline. Stop the service, preserve `data/` and the secret key, and restore according to the archive manifest.
- **Storage cleanup**: preview and confirm cleanup in the UI; deletion scope and permissions are validated by the backend.

## Runtime Boundaries

- Plugin Release/Git artifacts must be provided by the plugin repository with verifiable entrypoints; container drivers require local Docker and Docker Compose.
- Native Rust C2 payload builds require `rustc`, `cargo`, and the target toolchain; the `slim` / `kali` images do not bundle a Rust toolchain by default.
- System updates require the service to run from a Git worktree with a Rust toolchain; container orchestration and systemd/supervisor remain the deployment environment's responsibility.
- Automated tests do not replace live acceptance on a deployed instance; model compatibility, token cost, and real-target results depend on the actual configuration.
- Use this software only on systems you own or are explicitly authorized to test, within the agreed scope and applicable law.

## Browser and Proxy Extensions

- Burp Suite extension: [`plugins/burp-suite/panghusec-burp-extension`](plugins/burp-suite/panghusec-burp-extension)
- Chrome / Edge extension: [`plugins/browser-extension/panghusec-browser-extension`](plugins/browser-extension/panghusec-browser-extension)

## Recent Changes

- **2026-12-29 · Layout refactor v2 (breathing room) + misalignment sweep**: all 21 pages moved to the unified layout tokens above; the chat page dropped its nested cards (active tasks merged into the title pill, frameless message canvas, 1000px message/composer column, 272px collapsible session rail); a full overlap/clipping audit across 21 pages × 3 viewports fixed tab/result-count squeezing (e.g. Security “Pending · 0 items”), long-filename truncation, mobile chat stacking, toolbar cut-off, and row menus being covered by the next row’s sticky action cell. Function, APIs, and routes are unchanged.

- **2026-12-30 · Overlap deep sweep**: a stricter audit (21 pages × 1440/1280/1024/768/390, including absolutely-positioned elements and text-clipping assertions the previous audit skipped) found and fixed: the mobile topbar pushing the user avatar off-screen, table sort buttons clipping their labels, long URLs/filenames spilling over neighbouring cells, the chat session “more” button floating over the row, the mobile composer dock (sticky) covering the empty-state/examples, card headers squeezing titles against their actions, and KPI sub-text crushed beside ring charts. Follow-up CI fixes: card-header toolbars wrap full-width on mobile instead of overflowing (Knowledge/Settings @390), and dashboard KPI captions wrap instead of pushing past the viewport (@1024). The audit ships as `tests/overlap-sweep.spec.mjs`. Function, APIs, and routes are unchanged.

- **2026-12-30 · Interactive-component sweep**: every button/link/input/select/switch/tab/menu on all 21 pages × 1440/390 was enumerated and audited (static layout, hover shift, focus ring, and menu/tab/create-drawer expanded states). Fixes: the sticky first-column header losing its z-index and being covered blank by later columns after horizontal scroll (C2 @390), mobile sticky first + actions columns filling the viewport and crushing middle columns (first column capped at 140px, actions tightened), header sort buttons spilling over neighbouring columns (label ellipsis), long filename buttons overlapping the actions column in Files, undersized dashboard KPI jump buttons (now 28px), and a faint focus ring on the chat composer dock, and workflow stat cards whose inline outline suppressed the keyboard focus ring. The audit ships as `tests/component-sweep.spec.mjs`. Function, APIs, and routes are unchanged.

- **2026-12-30 · Unified button/control styles (desktop & mobile)**: all buttons/inputs/selects/tabs/chips/menu items now share one control-token set (desktop 42px primary / 34px small, 12/10px radius, 18/14px padding, 42px icon buttons; mobile tokens step up to 44/38px with 44px icon buttons and ≥44px touch targets), with identical hover/active/disabled/focus states site-wide; removed divergent inline pill-toolbar styles from 8 pages. Function, APIs, and routes are unchanged.

- **2026-12-30 · Clipping/overflow fixes + `/` skill invocation in chat**: fixed the chat session-filter selects clipping “全部项目/不归属项目” (stacked layout), the chat control bar squeezing its summary/“高级” button into vertical text (wrapping bar, non-shrinking items), and card toolbars sitting flush against card edges so edge controls looked cut off (30px inset, 16px on mobile). Chat now supports typing `/` in the composer to pick a skill from the skill library (keyboard ↑↓/Enter/Esc, selected skills shown as removable chips); sending carries `skills: [name]` and the backend validates each skill and injects its full SKILL.md instructions into the system prompt — unknown or disabled skills error explicitly instead of silently doing nothing. Regression: `tests/clip-overflow.spec.mjs`.

- **2026-12-30 · Low-level bug sweep + Docker socket by default**: fixed the chat "unassigned project" filter sending `project_unassigned=1`, which 400'd the whole page (frontend now sends `true`; backend leniently parses boolean/integer query params `1/0/yes/no` and non-numeric filter values so one filter box cannot break a page; asset port/vulnerability-count filters only send digits). Compose mounts the Docker socket by default and the image bundles Docker CLI + Compose, so capability-market container plugins install one-click out of the box; plugin probe error codes and actionable Chinese guidance fixed. Regression: `tests/param-sweep.spec.mjs` + Rust unit test. Settings form cards (model channels etc.) gained padding (left-edge text clipping), in-card text/charts/tab rows inset uniformly; deep sweep denominator 57 routes (21 pages + 12 settings sections + sub-tabs) + drawer open states on 21 pages (13 opened), each screenshotted. Regression: `tests/deep-sweep.spec.mjs`. CI Rust clippy doc-comment placement fixed (pagination doc moved above `normalize_limit`).
- **2026-12-31 · Dashboard KPI card clipping + full card-clip re-audit**: the overview KPI ring chart + caption sat side-by-side (~148px) wider than the card content box, so 未修复漏洞/受管资产/MTTR rings and captions were cut off at the right card edge. Ring now sits above its caption, centred, the micro-chart area sizes to content and the headline area shrinks, so nothing crosses the card edge at any width; the 活跃事件 dot matrix was also tightened. The previous deep sweep only audited `.card` and excluded elements already past the card edge (`.ph-kpi` is not a `.card`), which is why this slipped through — new `tests/card-clip-sweep.spec.mjs` audits every card-like container (`.card/.ph-kpi/.ph-panel/.hitl-card/.pgb-flex-card/.settings-nav-card`) across 57 routes × 1440/1024/390 for content crossing card edges or text clipping, plus a KPI-specific check at 1440/1280/1024/390; it also caught and fixed the Projects recent-facts row overflowing its card on mobile (fixed 260px+110px flex bases now shrink). Function, APIs, and routes are unchanged.

- **2026-12-31 · Loopback-only publish by default**: compose and `.env.example` now publish the console on `127.0.0.1` instead of `0.0.0.0`, so a copied deployment is not reachable from LAN/public networks out of the box; LAN/public access requires explicitly setting `PANGHU_BIND_HOST=0.0.0.0` (TLS reverse proxy + firewall/allowlist + changed initial password). The commented MCP port stays loopback-only even when the console bind is widened. Startup now warns on any non-loopback exposure, HTTPS included (previously plain HTTP only); under Compose the host publish bind is passed through as `PANGHU_BIND_HOST` so a loopback publish does not false-alarm on the in-container `0.0.0.0` listen address. Regression: Rust unit test `exposure_warning_covers_https_and_published_bind`. Also fixed ARTEX plugin install failing on arm64 Macs with `plugin_artifact_unavailable`: the built-in manifest moves to ARTEX 0.7.2 (multi-arch amd64+arm64 image) with the PostgreSQL image digest-pinned, image-digest resolution now verifies the index carries a linux/<host-arch> manifest and falls back to the host Docker CLI (`docker manifest inspect`) when the registry HTTP API is unreachable (TLS/proxy), instead of misreporting a registry failure as a missing architecture; the error text no longer claims an architecture mismatch. Regression: Rust unit test `index_and_docker_manifest_arch_selection`.

- **2026-12-31 · Navigation rebalance (capability slimming)**: “能力” (Capability) now keeps only its 6 core pages (Capability Platform / MCP / Knowledge / Skills / Agents / Roles; badge 10→6). The former “更多作业” (More work) 4 pages moved to their nearest neighbours — Projects and Files joined the “任务” (Tasks) secondary column (Tasks / Projects / Files, 3 items), WebShell and C2 joined the “测评” (Assessments) secondary column (Deep Assessments / WebShell / C2, 3 items). The rail stays at 9 items, secondary columns keep the in-flow expand + count style, and the mobile drawer and command palette are unchanged. Function, APIs, and routes are unchanged. Regression: `tests/v24-rail.spec.mjs` + `tests/overlay-fix.spec.mjs`.

- **2026-12-31 · Frontend CI timeout fix**: the 400+ browser regression tests ran on a single Playwright worker inside the 15-minute Frontend build job and timed out. The workflow now splits build/bundle/unit checks from the browser suite, shards the suite across four parallel jobs with two workers each, caches npm and Playwright browsers, cancels superseded runs on the same ref, and gives each shard a 20-minute budget. Every test still runs on every push/PR; function, APIs, and routes are unchanged.

- **2027-01-01 · Large-table virtual scrolling in paginated mode**: DataTable previously disabled virtual scrolling whenever pagination was present, so a vulnerabilities response returning 1000 rows at once rendered all 1000 into the DOM (~5.2s first paint). Virtualisation now keys off the actual row count — over 200 rows and beyond the page size window-renders ~10 DOM rows (1000-row first paint ~1.6s in the regression test) — while normal pagination (rows ≤ page size ≤ 100) is unchanged. Row-height calibration now runs once per density/column set and locks the measured height; re-measuring the window's first row on every render oscillated with variable-height rows and crashed the page (React maximum update depth) while scrolling. Regression: `tests/polish.spec.mjs` 1000-row case now asserts the DOM stays within the virtual window. Function, APIs, and routes are unchanged.

## License

Licensed under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE) for attribution notices. Report security issues according to [SECURITY.md](SECURITY.md).

> **Authorized use only.** PanghuSec is provided for education, research, and authorized security testing. Only use it against systems you own or have explicit written permission to test, within the agreed scope and applicable law. You are responsible for your own actions.
