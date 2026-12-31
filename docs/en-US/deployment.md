# Deployment Guide

[中文](../zh-CN/deployment.md)

PanghuSec runs as a single Rust service, `panghusec-server`, locally, in Docker, or under systemd/supervisor. Read the [Security Model](security-model.md) before production deployment.

## Prerequisites

- Rust 1.90+ for source builds and execution.
- Python 3.10+ for some MCP servers and tool scripts.
- SQLite is file-backed by default; no external database is required.
- Security tools such as `nmap`, `sqlmap`, and `nuclei` must be installed in `PATH`; YAML recipes only describe commands.
- At least one `ai.channels` entry. Both `openai_compatible` and `claude` are handled by Rust providers.

Persistent paths to back up:

```text
config.yaml
data/
chat_uploads/
tools/
roles/
skills/
agents/
knowledge_base/
```

## Quick start

```bash
cp config.example.yaml config.yaml
bash run.sh
```

`run.sh` builds the Rust release binary, prepares the Python tool environment, and starts the server. HTTPS is the default. For local plain HTTP:

```bash
bash run.sh --http
```

The default configuration creates and reuses `data/tls/self-signed.pem`. Use Docker Compose or systemd/supervisor for long-running deployments.

## Docker

Two flavors share the same Rust server:

| Flavor | Image or target | Contents |
| --- | --- | --- |
| `slim` (default) | published image `ghcr.io/yunper-wang/panghusec:slim`, or local target `slim` | Debian Bookworm Slim, Rust server, Python venv, basic network tools |
| `kali` | local target `kali` only (no prebuilt image published yet) | Kali Rolling and common security tools |

```bash
cp .env.example .env
docker compose up -d
```

> **Breaking change:** only `PANGHU_*` environment variables are honored (in `.env`, systemd units, and shell profiles alike). Variables using the pre-rename legacy prefixes are ignored with no error and defaults apply, so rename every legacy variable to its `PANGHU_*` counterpart before upgrading — otherwise the image, port, bind host, data directory, or HTTP/HTTPS mode may silently revert to defaults.

Local build:

```bash
PANGHU_DOCKER_TARGET=slim docker compose up -d --build
docker compose logs -f panghusec
```

Optional mirrors:

```dotenv
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
NPM_REGISTRY=https://registry.npmmirror.com
```

### Persistent volumes

Storage is bound automatically -- no manual directory or bind mount. On the
first `docker compose up -d`, Docker creates named volumes; data survives
image upgrades and container recreation:

- `panghusec-config -> /app/config`: `config.yaml`
- `panghusec-data -> /app/data`: SQLite, Rust sessions, self-signed certificate
- `panghusec-uploads -> /app/chat_uploads`: uploaded attachments
- `panghusec-knowledge -> /app/knowledge_base`: knowledge files
- `panghusec-log`, `panghusec-tmp`: logs and task workspace
- Uncomment the `roles/skills/tools/agents` mounts to persist custom resources

The storage quota defaults to 10GB and is configurable (`0` = unlimited):

```bash
PANGHU_STORAGE_QUOTA_GB=50 docker compose up -d   # raise to 50GB
```

The quota is a soft guardrail: past 90% or over quota, the container startup
log and Settings > Storage warn in plain language to clean up or raise the
quota. It never blocks startup or deletes data (Docker named volumes have no
portable hard size cap).

To keep data in a host directory instead (or migrate an old `./docker-data/`),
add a `docker-compose.override.yml` remapping the mounts back to bind mounts
(`./docker-data/config:/app/config`, etc.) and copy the old data in.

### Operations

- The console port is published on `127.0.0.1` only by default. Terminate TLS at a reverse proxy: keep `PANGHU_BIND_HOST=127.0.0.1` (the default) and set `PANGHU_HTTP=true`. To expose the console on LAN/public networks deliberately, set `PANGHU_BIND_HOST=0.0.0.0` — change the initial admin password first and add a firewall/allowlist; a non-loopback bind prints a startup warning (HTTPS included).
- Reach a host model: use `http://host.docker.internal:11434/v1`.
- Reset admin password:

  ```bash
  docker compose exec -it panghusec panghusec-server --reset-admin-password
  ```

  The initial/reset password is `Admin@123` (account `admin`); the first
  login forces a password change before anything else can be used. Setting
  `PANGHU_ADMIN_PASSWORD` overrides the initial password.

- Upgrade:

  ```bash
  docker compose pull && docker compose up -d
  ```

## Source and binary

```bash
cargo run --locked --manifest-path rust/Cargo.toml -p panghusec-server -- --config config.yaml --http
```

Release build:

```bash
cargo build --release --locked --manifest-path rust/Cargo.toml -p panghusec-server
./rust/target/release/panghusec-server --config config.yaml
```

A release directory needs `panghusec-server`, `config.yaml`, `web/static/`, and custom resource directories. Build the standalone host with `bash scripts/build-rust-runtime.sh`.

## HTTPS

Local self-signed:

```yaml
server:
  tls_enabled: true
  tls_auto_self_sign: true
```

Production certificate:

```yaml
server:
  host: 0.0.0.0
  port: 8080
  tls_enabled: true
  tls_cert_path: /etc/letsencrypt/live/example.com/fullchain.pem
  tls_key_path: /etc/letsencrypt/live/example.com/privkey.pem
```

With TLS enabled, same-port HTTP receives a `308` redirect by default; set `server.tls_http_redirect: false` to disable it.

## Reverse proxy

Nginx must disable SSE buffering and forward WebSocket upgrades:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
}
```

When TLS terminates at the proxy, forward to an upstream started with `PANGHU_HTTP=true`.

## systemd

```ini
[Unit]
Description=PanghuSec
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/PanghuSec
Environment=PANGHU_ADMIN_PASSWORD=
ExecStart=/opt/PanghuSec/rust/target/release/panghusec-server --config /opt/PanghuSec/config.yaml
Restart=on-failure
RestartSec=5
User=panghu

[Install]
WantedBy=multi-user.target
```

Use `./upgrade.sh --no-stop` under systemd, then restart the unit yourself.

## Backups

Stop writers and copy configuration, `data/`, uploads, and custom resources together for a consistent backup. For a live single-database snapshot:

```bash
backup_dir=$(mktemp -d)
sqlite3 -readonly data/conversations.db ".backup '$backup_dir/conversations.db'"
sqlite3 "$backup_dir/conversations.db" 'PRAGMA integrity_check;'
```

The result must be `ok`. Credential encryption uses `secret.key` beside the database or the external `PANGHU_SECRET_KEY`; retain or restore that key with the database.

## Upgrade and rollback

Git worktree:

```bash
./upgrade.sh --check
./upgrade.sh
```

The script fetches, fast-forwards, builds with Cargo, and replaces `panghusec` while saving the previous binary under `.upgrade-backup/`.

Rollback:

```bash
./upgrade.sh --rollback
```

For a Release tarball install:

```bash
./upgrade.sh --tag vX.Y.Z --repo yunper-wang/PanghuSec
```

Always back up `config.yaml`, `data/`, and custom resources first. If a release changes the database schema, restore data as well as the binary.

## Acceptance checklist

1. `/` opens without a TLS redirect loop.
2. `GET /healthz` succeeds.
3. Admin login and password change work.
4. Model channel test and streaming chat work.
5. Tool catalog, YAML recipes, and MCP work.
6. Batch tasks, workflows, and deep assessments work.
7. C2/WebShell/Terminal are enabled only as intended with correct permissions.
8. Logs, audit, backups, and update APIs work.
