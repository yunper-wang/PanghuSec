<div align="center">
  <img src="images/logo.png" alt="PanghuSec" width="144">
  <h1>PanghuSec</h1>
  <p><strong>A self-hosted Rust security-agent platform: AI agents doing security work inside verifiable, governable boundaries.</strong></p>
  <p>
    <a href="https://github.com/yunper-wang/PanghuSec/actions/workflows/rust.yml"><img alt="Rust quality" src="https://github.com/yunper-wang/PanghuSec/actions/workflows/rust.yml/badge.svg"></a>
    <a href="https://github.com/yunper-wang/PanghuSec/actions/workflows/frontend-build.yml"><img alt="Frontend build" src="https://github.com/yunper-wang/PanghuSec/actions/workflows/frontend-build.yml/badge.svg"></a>
    <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  </p>
  <p><a href="README_CN.md">中文</a> · <strong>English</strong></p>
</div>

PanghuSec brings interactive security chat, goal-driven deep assessments, batch task queues, project assets, and vulnerability/evidence management into one self-hosted platform. The backend and agent runtime are native Rust (`panghusec-server`), the frontend is a React 19 single-page app, and data lives in SQLite — a single container is enough to deploy.

It is built around three ideas: **verifiable execution** (every tool call leaves a receipt and an evidence ledger entry), **extensible capability** (skills, roles, agents, tool recipes, MCP servers, and plugins are all managed in the UI), and **governable boundaries** (RBAC, scope discipline, human-in-the-loop approvals, audit logs, and loopback-only publishing by default).

## Screenshots

| Dashboard | Dashboard (dark) |
| :---: | :---: |
| ![Dashboard](images/dashboard.png) | ![Dashboard (dark)](images/dark.png) |

## Quick start (Docker, recommended)

On a new machine you only need Docker with Compose:

```bash
git clone https://github.com/yunper-wang/PanghuSec.git
cd PanghuSec
docker compose pull && docker compose up -d
```

Open **https://127.0.0.1:8080/** and sign in as `admin` with the initial password `Admin@123`; the first sign-in forces a password change. The certificate is self-signed, so click **Advanced → Proceed to 127.0.0.1** once when the browser warns — otherwise the login request is blocked by the certificate check.

Out-of-the-box defaults:

- **Loopback-only publishing**: the console port binds `127.0.0.1` by default, so copying the compose file onto a cloud host does not expose the console to your LAN or the internet.
- **Storage bound automatically**: six Docker named volumes are created for you and survive container/image upgrades. A soft quota defaults to 10 GB (`PANGHU_STORAGE_QUOTA_GB`, `0` = unlimited); exceeding it only warns — it never blocks startup or deletes data.
- **One-click container plugins**: compose mounts the Docker socket by default and the image bundles the Docker CLI and Compose plugin, so container plugins from the capability marketplace (e.g. ARTEX) install in one click. Socket access is effectively host-root — only run trusted plugins. To disable it, delete the socket line in `docker-compose.yml` and run `docker compose up -d` again.
- **Dual-architecture image**: the published `ghcr.io/yunper-wang/panghusec:slim` supports both `linux/amd64` and `linux/arm64`, built natively (no emulation).

If `docker compose` is not recognized (no Compose plugin — common with Colima), install the standalone binary (macOS: `brew install docker-compose`) and use `docker-compose` in place of `docker compose`.

### First run

1. Change the initial password (mandatory, cannot be skipped).
2. Under **Settings → Model channels & connection test**, configure a model channel that supports tool calling — OpenAI-compatible, DeepSeek, or Anthropic. API keys stay server-side; the browser never sees them.
3. Give tasks in **Chat**; type `/` to pick a skill from the library and inject it into the conversation.
4. Use **Deep assessments** for long-running autonomous exploration, and the **Tasks** queue for batch work.

### Updating an existing deployment

```bash
cd PanghuSec
git pull
docker compose pull && docker compose up -d
```

Data in the named volumes is unaffected. If your older deployment used a `./docker-data` directory mount, read the migration notes in the [deployment docs](docs/en-US/deployment.md) before updating, so the switch to named volumes does not look like lost data.

### Exposing it beyond loopback (careful)

To reach the console from your LAN or the internet, explicitly set `PANGHU_BIND_HOST=0.0.0.0` in `.env` — and only with the initial admin password changed, a TLS reverse proxy in front, and a firewall/allowlist. Non-loopback binds print a startup warning (HTTPS included). When a reverse proxy terminates TLS, set `PANGHU_HTTP=true` so the container serves plain HTTP behind it.

## Features

The UI has 21 pages behind a 9-item rail grouped by work domain. "Capability" keeps only its 6 core pages (capability platform / MCP / knowledge / skills / agents / roles); projects and files live under "Tasks", WebShell and C2 under "Assess".

| Domain | Capability |
| --- | --- |
| Chat & agent runtime | Single-agent, Deep, Plan-Execute, and Supervisor multi-agent modes; streaming output, tool-call loop, cancellation and steering, context compaction, session persistence and resume; `/` in the composer picks a skill and injects its full instructions into the system prompt, with explicit errors for unknown/disabled skills |
| Deep assessments | Goal- and acceptance-driven long-running autonomous exploration: exploration graph, intent queue, human Q&A, pause/resume/reopen/archive, step dependencies, deadlock diagnosis, receipt reconciliation |
| Tasks & projects | Batch task queue (concurrency control, pause/resume/rerun, cron schedules), projects with fact boards, file management, evidence linking |
| Assets & vulnerabilities | Asset library (bulk import/update/delete, scope discipline), vulnerability CRUD and statistics, verification levels, retesting, evidence request/import/export, attack-chain graph, ASM tasks and result sync |
| Assessment tooling | WebShell connections with command history and multi-encoding output decoding; C2 HTTP/HTTPS/WebSocket/TCP listeners, sessions, tasks, profiles, file transfer, and native Rust payload builds |
| Capability & tools | Capability platform (plugin catalog, manifest validation, install/upgrade/enable/disable/uninstall, health checks, data-snapshot rollback), MCP federation (HTTP/SSE/stdio tool discovery, enable/disable, SHA-256 trust baseline and drift detection for tool catalogs), knowledge base (Markdown + SQLite dual-write, keyword/local-vector retrieval), skills, agents, roles |
| Workflows | Workflow definition CRUD, DAG/node validation, dry runs, run details, node replay, approval recovery |
| Governance & operations | RBAC with per-permission scopes, HITL approval policies and allowlists, tool-call guards, audit logs, token-usage monitoring, notification center, encrypted backup/restore, system updates with rollback, storage cleanup, Prometheus metrics |
| Chat bots | One-time binding codes; WeChat iLink, WeCom, Telegram, Slack, Discord, DingTalk, Feishu, and official QQ bot gateways |

The repository ships **23 skill packs, 13 roles, 14 agents, and 90 YAML tool recipes**, all viewable and extensible in the UI. Tool recipes describe how to invoke tools; they do not bundle third-party security binaries. The `kali` image variant (local build) preinstalls common tools.

The frontend uses a light, premium design system (DF-1 aperture-watch mark) with unified layout tokens across all 21 pages, separate desktop/mobile control sizing, and windowed virtual scrolling for thousand-row tables. Layout, occlusion, clipping, and component states are guarded by 400+ browser regression tests (see [Development & testing](#development--testing)).

## Architecture

| Component | Responsibility |
| --- | --- |
| `rust/crates/panghusec-server` | HTTP/SSE/NDJSON API, SQLite schema and migrations, RBAC, runtime execution, scheduler workers, Plugin Hub, C2/ASM/WebShell, updates, backups, static frontend hosting |
| `rust/crates/agent-runtime` | Run state machine, tool loop, context compaction, steering, evidence ledger, mission acceptance, sub-agents and multi-agent coordination, workflows |
| `rust/crates/agent-provider` | OpenAI-compatible, DeepSeek, Anthropic, and echo providers; streaming events, retries, failover |
| `rust/crates/agent-tools` et al. | Tool registry, workspace-bounded built-in tools, YAML security tool recipes, HITL, execution receipts |
| `web/frontend` | React 19 + Vite source; build output goes to `web/static/app` and is committed |
| `skills/`, `roles/`, `agents/`, `tools/` | Skill packs, roles, agent prompts, tool recipes |

```text
PanghuSec/
├── rust/crates/          # Backend and agent runtime (Cargo workspace)
├── web/
│   ├── frontend/         # React 19 + Vite source and browser regression tests
│   └── static/app/       # Prebuilt frontend, served by panghusec-server
├── skills/  roles/  agents/  tools/   # Built-in capability assets
├── mcp-servers/          # Built-in MCP servers
├── plugins/              # Burp Suite and browser extensions
├── docs/                 # English and Chinese documentation
├── config.example.yaml   # Configuration template
├── docker-compose.yml    # Recommended deployment
└── Dockerfile            # slim / kali build targets
```

Tool-safety boundaries in the runtime: built-in file tools (`read_file` / `write_file` / `list_files` / `grep`) are confined to `agent.workspace_root_dir` with path-traversal and symlink-escape protection; `shell` and `http_fetch` are off by default and must be enabled explicitly. Tool calls go through JSON Schema validation, HITL approval, and idempotent receipts, with output isolation and spill files.

## Configuration

[`config.example.yaml`](config.example.yaml) is the source of truth for configuration. Only `PANGHU_*` environment variables are honored; legacy names are refused at startup by a fail-closed guard that tells you to rename them, instead of being silently ignored. Common variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PANGHU_IMAGE` | `ghcr.io/yunper-wang/panghusec:slim` | Image compose pulls |
| `PANGHU_BIND_HOST` | `127.0.0.1` | Console publish bind; set `0.0.0.0` only to expose it deliberately |
| `PANGHU_PORT` | `8080` | Host port |
| `PANGHU_HTTP` / `PANGHU_HTTPS` | follows config | Protocol override; set `PANGHU_HTTP=true` behind a TLS-terminating reverse proxy |
| `PANGHU_STORAGE_QUOTA_GB` | `10` | Storage soft quota in GB; `0` = unlimited |
| `PANGHU_ADMIN_PASSWORD` | unset | If set, the initial admin uses it with no forced change; otherwise `Admin@123` with a forced change |
| `PANGHU_DOCKER_TARGET` | `slim` | Local build target: `slim` or `kali` (full tooling, no prebuilt image yet) |

Forgot the admin password? `--reset-admin-password` resets it to `Admin@123` with a forced change. Model channels, knowledge base, backups, audit retention, and more are managed in Settings; see the [configuration docs](docs/en-US/configuration.md).

## Local development

Requirements: a stable Rust toolchain, Node.js 22+ (to rebuild the frontend), Python 3.10+ (local security-tool dependencies), and Git.

```bash
cp config.example.yaml config.yaml
bash run.sh --http        # builds the release binary, prepares a Python venv, starts the server
```

Or build manually:

```bash
cargo build --release --manifest-path rust/Cargo.toml -p panghusec-server
./rust/target/release/panghusec-server --config config.yaml --http
```

Entry points differ in defaults: `run.sh` and Docker (via `config.example.yaml`) enable HTTPS with a reusable self-signed certificate; the bare binary defaults to plain HTTP unless you pass `--https`, set `PANGHU_HTTPS=true`, or enable TLS in config. The initial admin is likewise `admin` / `Admin@123` with a forced change (unless `PANGHU_ADMIN_PASSWORD` is set).

Frontend development:

```bash
cd web/frontend
npm ci
npm run dev        # local development
npm run build      # build into web/static/app
```

## Development & testing

```bash
# Rust
cd rust
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets

# Frontend
cd web/frontend
npm run build       # output must be committed in sync with sources
npm run audit:api   # frontend calls vs. Rust route contract audit
npm run test:unit
npm run test:ui     # 400+ Playwright browser regression tests (4 parallel CI shards)
```

CI runs Rust quality, frontend build and browser regression, the API contract audit, container configuration, and plugin authentication checks on every push/PR. `scripts/run-production-acceptance.sh` wraps the local acceptance flow; `--live` checks a deployed instance.

> **Repository rule**: every change must update both `README.md` and `README_CN.md` in the same PR.

## Documentation

| Topic | Links |
| --- | --- |
| Documentation index | [English](docs/en-US/README.md) · [中文](docs/zh-CN/README.md) |
| Deployment | [English](docs/en-US/deployment.md) · [中文](docs/zh-CN/deployment.md) |
| Configuration | [English](docs/en-US/configuration.md) · [中文](docs/zh-CN/configuration.md) |
| Agent runtime / multi-agent coordination | [English](docs/en-US/agent-runtime.md) · [中文](docs/zh-CN/agent-runtime.md) / [English](docs/en-US/multi-agent-runtime.md) · [中文](docs/zh-CN/multi-agent-runtime.md) |
| Security model / hardening | [English](docs/en-US/security-model.md) · [中文](docs/zh-CN/security-model.md) / [English](docs/en-US/security-hardening.md) · [中文](docs/zh-CN/security-hardening.md) |
| API reference | [English](docs/en-US/api-reference.md) · [中文](docs/zh-CN/api-reference.md) |
| Testing | [English](docs/en-US/testing.md) · [中文](docs/zh-CN/testing.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |

Browser and proxy plugins: [Burp Suite extension](plugins/burp-suite/panghusec-burp-extension) · [Chrome / Edge extension](plugins/browser-extension/panghusec-browser-extension).

## Operational boundaries & troubleshooting

- **Model request failures**: check Base URL, API key, model name, and network under **Settings → Model channels & connection test** first; `provider transport error` usually means an unreachable gateway, proxy issue, or timeout.
- **Knowledge base disabled / no retrieval key**: requests fail fast with configuration guidance instead of hanging.
- **Native C2 payload builds** need `rustc` / `cargo` and the target toolchain in the runtime environment; the `slim` / `kali` images do not bundle a Rust toolchain.
- **System updates** require running from a Git worktree with a Rust toolchain; container orchestration and systemd/supervisor remain the deployment environment's job. Backup export works online; restore is an offline procedure.
- **Plugins**: release/Git artifacts must provide a verifiable entry point from the plugin repository; the container driver needs local Docker and Compose. Some plugins (e.g. ARTEX) also depend on their own sandbox components for full task execution — a successful install does not guarantee every plugin feature works.
- Automated tests do not replace live acceptance in a real deployment; model compatibility, token cost, and real-target effectiveness depend on your configuration.

## License

Released under the [Apache License 2.0](LICENSE); attribution in [NOTICE](NOTICE). Report security issues per [SECURITY.md](SECURITY.md).

> **Authorized use only.** PanghuSec is for education, research, and authorized security testing. Use it only on systems you own or have explicit written authorization to test, within the agreed scope and applicable law. You are responsible for your own actions.
