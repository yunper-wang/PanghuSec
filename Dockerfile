# syntax=docker/dockerfile:1.7

# ==============================================================================
# PanghuSec Multi-Stage Dockerfile
#
# Targets:
#   - slim (default): Lightweight Debian Bookworm runtime with the Rust server,
#                     Python venv & core net tools.
#   - kali:           Full security assessment image based on Kali Linux with
#                     pre-installed offensive CLI tools (nmap, sqlmap, nuclei,
#                     ffuf, gobuster, subfinder, httpx-toolkit, hydra, etc.).
#
# Examples:
#   docker build -t panghusec:slim .
#   docker build --target kali -t panghusec:kali .
# ==============================================================================

ARG NODE_IMAGE=node:22-bookworm-slim
ARG RUST_IMAGE=rust:1.90-bookworm
ARG SLIM_BASE_IMAGE=debian:bookworm-slim
ARG KALI_BASE_IMAGE=kalilinux/kali-rolling
ARG DOCKER_CLI_IMAGE=docker:27-cli

# ------------------------------------------------------------------------------
# Docker CLI (+ Compose plugin) so container plugins work out of the box
# when the host socket is mounted (compose mounts it by default).
FROM ${DOCKER_CLI_IMAGE} AS docker-cli

# Stage 1: Node.js 22 frontend build toolchain
# ------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS node-runtime

# ------------------------------------------------------------------------------
# Stage 2: Frontend static assets (uses prebuilt web/static by default;
#          set --build-arg BUILD_FRONTEND=true to recompile from web/frontend)
# ------------------------------------------------------------------------------
FROM node-runtime AS frontend-builder
ARG BUILD_FRONTEND=false
ARG NPM_REGISTRY=https://registry.npmjs.org
WORKDIR /src

COPY web/static ./web/static
COPY web/frontend/package.json web/frontend/package-lock.json ./web/frontend/
COPY web/frontend ./web/frontend

RUN if [ "${BUILD_FRONTEND}" = "true" ]; then \
        npm --prefix web/frontend ci --registry="${NPM_REGISTRY}" --no-audit --no-fund && \
        npm --prefix web/frontend run build; \
    fi && \
    test -f web/static/app/index.html

# ------------------------------------------------------------------------------
# Stage 3: Rust server
# ------------------------------------------------------------------------------
FROM ${RUST_IMAGE} AS rust-builder
WORKDIR /src
COPY rust/Cargo.toml rust/Cargo.lock ./rust/
COPY rust/crates ./rust/crates
RUN cargo build --release --locked --manifest-path rust/Cargo.toml -p panghusec-server

# ------------------------------------------------------------------------------
# Stage 4: Lightweight standard runtime target ("slim")
# ------------------------------------------------------------------------------
FROM ${SLIM_BASE_IMAGE} AS slim
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG VCS_REF=""

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=Asia/Shanghai \
    PANGHU_CONTAINER=docker \
    PANGHU_BUILD_REVISION=${VCS_REF} \
    PANGHU_ROOT=/app \
    PANGHU_STORAGE_QUOTA_GB=10 \
    VIRTUAL_ENV=/opt/panghu/venv \
    PATH="/opt/panghu/venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

RUN apt-get update && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        curl \
        dnsutils \
        file \
        git \
        ripgrep \
        iputils-ping \
        jq \
        libsqlite3-0 \
        libstdc++6 \
        netcat-openbsd \
        nmap \
        openssh-client \
        openssl \
        procps \
        python3 \
        python3-pip \
        python3-venv \
        sqlite3 \
        tini \
        tzdata \
        unzip \
        wget \
        whois \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /tmp/requirements.txt
RUN python3 -m venv "${VIRTUAL_ENV}" && \
    "${VIRTUAL_ENV}/bin/pip" install --no-cache-dir --index-url "${PIP_INDEX_URL}" --upgrade pip && \
    "${VIRTUAL_ENV}/bin/pip" install --no-cache-dir --index-url "${PIP_INDEX_URL}" -r /tmp/requirements.txt && \
    rm -f /tmp/requirements.txt

WORKDIR /app

COPY --from=rust-builder /src/rust/target/release/panghusec-server /usr/local/bin/panghusec-server
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=frontend-builder /src/web/static /app/web/static
COPY config.example.yaml LICENSE NOTICE SECURITY.md /app/
COPY mcp-servers /app/mcp-servers
COPY roles /opt/panghu/seed/roles
COPY skills /opt/panghu/seed/skills
COPY tools /opt/panghu/seed/tools
COPY agents /opt/panghu/seed/agents
COPY knowledge_base /opt/panghu/seed/knowledge_base
COPY docker/entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY docker/healthcheck.sh /usr/local/bin/docker-healthcheck.sh

RUN chmod +x /usr/local/bin/panghusec-server /usr/local/bin/docker-entrypoint.sh /usr/local/bin/docker-healthcheck.sh && \
    ln -sfn /usr/local/bin/panghusec-server /app/panghusec-server && \
    mkdir -p /app/config /app/data /app/chat_uploads /app/log /app/tmp \
             /app/roles /app/skills /app/tools /app/agents /app/knowledge_base && \
    cp -a /opt/panghu/seed/. /app/

EXPOSE 8080 8081
VOLUME ["/app/config", "/app/data", "/app/chat_uploads", "/app/log", "/app/tmp", "/app/knowledge_base"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
    CMD ["/usr/local/bin/docker-healthcheck.sh"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD []

# ------------------------------------------------------------------------------
# Stage 5: Full offensive-tooling runtime target ("kali")
# ------------------------------------------------------------------------------
FROM ${KALI_BASE_IMAGE} AS kali
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG KALI_EXTRA_PACKAGES=""
ARG VCS_REF=""

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=Asia/Shanghai \
    PANGHU_CONTAINER=docker \
    PANGHU_BUILD_REVISION=${VCS_REF} \
    PANGHU_ROOT=/app \
    PANGHU_STORAGE_QUOTA_GB=10 \
    VIRTUAL_ENV=/opt/panghu/venv \
    PATH="/opt/panghu/venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

RUN apt-get update && apt-get install -y --no-install-recommends \
        bash \
        binutils \
        ca-certificates \
        curl \
        dnsutils \
        file \
        git \
        ripgrep \
        iputils-ping \
        jq \
        libsqlite3-0 \
        libstdc++6 \
        netcat-traditional \
        nmap \
        openssh-client \
        openssl \
        procps \
        python3 \
        python3-pip \
        python3-venv \
        socat \
        sqlite3 \
        tini \
        tzdata \
        unzip \
        wget \
        whois && \
    AVAIL_PKGS="" && \
    for pkg in \
        binwalk \
        dirb \
        dnsenum \
        enum4linux \
        exiftool \
        ffuf \
        fierce \
        foremost \
        gdb \
        gobuster \
        hashcat \
        httpx-toolkit \
        hydra \
        john \
        masscan \
        nikto \
        nuclei \
        radare2 \
        responder \
        smbclient \
        sqlmap \
        subfinder \
        wafw00f \
        wfuzz \
        whatweb \
        ${KALI_EXTRA_PACKAGES}; do \
        if apt-cache show "${pkg}" >/dev/null 2>&1; then \
            AVAIL_PKGS="${AVAIL_PKGS} ${pkg}"; \
        else \
            echo "[kali-build] Package ${pkg} unavailable on this architecture, skipping"; \
        fi; \
    done && \
    if [ -n "${AVAIL_PKGS}" ]; then \
        apt-get install -y --no-install-recommends ${AVAIL_PKGS}; \
    fi && \
    rm -rf /var/lib/apt/lists/*

COPY requirements.txt /tmp/requirements.txt
RUN python3 -m venv "${VIRTUAL_ENV}" && \
    "${VIRTUAL_ENV}/bin/pip" install --no-cache-dir --index-url "${PIP_INDEX_URL}" --upgrade pip && \
    "${VIRTUAL_ENV}/bin/pip" install --no-cache-dir --index-url "${PIP_INDEX_URL}" -r /tmp/requirements.txt && \
    rm -f /tmp/requirements.txt

WORKDIR /app

COPY --from=rust-builder /src/rust/target/release/panghusec-server /usr/local/bin/panghusec-server
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=frontend-builder /src/web/static /app/web/static
COPY config.example.yaml LICENSE NOTICE SECURITY.md /app/
COPY mcp-servers /app/mcp-servers
COPY roles /opt/panghu/seed/roles
COPY skills /opt/panghu/seed/skills
COPY tools /opt/panghu/seed/tools
COPY agents /opt/panghu/seed/agents
COPY knowledge_base /opt/panghu/seed/knowledge_base
COPY docker/entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY docker/healthcheck.sh /usr/local/bin/docker-healthcheck.sh

RUN chmod +x /usr/local/bin/panghusec-server /usr/local/bin/docker-entrypoint.sh /usr/local/bin/docker-healthcheck.sh && \
    ln -sfn /usr/local/bin/panghusec-server /app/panghusec-server && \
    mkdir -p /app/config /app/data /app/chat_uploads /app/log /app/tmp \
             /app/roles /app/skills /app/tools /app/agents /app/knowledge_base && \
    cp -a /opt/panghu/seed/. /app/

EXPOSE 8080 8081
VOLUME ["/app/config", "/app/data", "/app/chat_uploads", "/app/log", "/app/tmp", "/app/knowledge_base"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
    CMD ["/usr/local/bin/docker-healthcheck.sh"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD []

# ------------------------------------------------------------------------------
# Default target -> slim
# ------------------------------------------------------------------------------
FROM slim AS release
