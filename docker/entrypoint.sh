#!/usr/bin/env bash
set -euo pipefail

APP_ROOT="${PANGHU_ROOT:-/app}"
SEED_ROOT="/opt/panghu/seed"

# Allow arbitrary utility commands such as: docker compose run --rm panghusec bash
if [ "$#" -gt 0 ]; then
    case "$1" in
        -*|panghusec-server|./panghusec-server|/usr/local/bin/panghusec-server|panghusec|./panghusec|/usr/local/bin/panghusec)
            ;;
        *)
            exec "$@"
            ;;
    esac
fi

# Strip optional leading binary name so flags can be normalized consistently
if [ "$#" -gt 0 ]; then
    case "$1" in
        panghusec-server|./panghusec-server|/usr/local/bin/panghusec-server|panghusec|./panghusec|/usr/local/bin/panghusec)
            shift
            ;;
    esac
fi

# Fail-closed guard (#659): pre-rename environment variables are no longer
# read. If any is still set to a non-empty value (e.g. passed through by
# docker-compose from a legacy .env), refuse to start instead of silently
# falling back to wider defaults (bind host / data dir / TLS). Only variable
# names are printed, never values. The legacy prefixes below are written
# as plaintext literals and registered in the trace ledger
# (disposition: exempt-guard, #672 section 7 / #682 rework): this guard
# only rejects, it never reads legacy values as configuration, and it
# must not hide old names by string assembly. Review/removal condition:
# next major release, once legacy deployments are assumed migrated.
legacy_prefix_a='CSAI_'
legacy_prefix_b='CYBERSTRIKE_'
legacy_found=""
while IFS= read -r env_name; do
    case "$env_name" in
        "$legacy_prefix_a"*|"$legacy_prefix_b"*)
            env_value="${!env_name:-}"
            if [ -n "$(printf '%s' "$env_value" | tr -d '[:space:]')" ]; then
                legacy_found="$legacy_found $env_name"
            fi
            ;;
    esac
done <<EOF
$(compgen -e)
EOF
if [ -n "$legacy_found" ]; then
    # M6 observation hit lines (names only, never values); format must
    # match scripts/deprecation_report.py.
    for legacy_name in $legacy_found; do
        echo "PANGHU_DEPRECATION v=1 ts=$(date +%s) item=legacy-env-guard detail=$legacy_name" >&2
    done
    echo "[docker-entrypoint] Refusing to start: legacy environment variable(s) still set:$legacy_found" >&2
    echo "[docker-entrypoint] They are no longer honored; rename each to its PANGHU_* equivalent and restart." >&2
    exit 1
fi

cd "$APP_ROOT"

# Ensure persistent runtime directories exist
mkdir -p \
    "$APP_ROOT/config" \
    "$APP_ROOT/data" \
    "$APP_ROOT/chat_uploads" \
    "$APP_ROOT/log" \
    "$APP_ROOT/tmp"

# Storage soft quota (default 10GB, PANGHU_STORAGE_QUOTA_GB; 0 = unlimited).
# Named volumes are bound automatically by compose, so there is nothing to
# set up here; this only warns in plain language when usage approaches or
# exceeds the quota. It never blocks startup and never deletes data --
# Docker named volumes have no portable hard size cap, so the quota is a
# guardrail prompt, not a filesystem limit.
quota_gb="${PANGHU_STORAGE_QUOTA_GB:-10}"
case "$quota_gb" in
    ''|*[!0-9.]*)
        echo "[docker-entrypoint] 存储配额 PANGHU_STORAGE_QUOTA_GB=$quota_gb 不是数字，已按默认 10GB 处理（设 0 为不限）。"
        quota_gb=10
        ;;
esac
if [ "$quota_gb" != "0" ]; then
    used_kb="$(du -sk "$APP_ROOT/config" "$APP_ROOT/data" "$APP_ROOT/chat_uploads" \
        "$APP_ROOT/log" "$APP_ROOT/tmp" "$APP_ROOT/knowledge_base" 2>/dev/null \
        | awk '{sum += $1} END {print sum + 0}')"
    quota_kb="$(awk -v gb="$quota_gb" 'BEGIN {printf "%d", gb * 1024 * 1024}')"
    if [ "$quota_kb" -gt 0 ] && [ "$used_kb" -ge "$quota_kb" ]; then
        echo "[docker-entrypoint] 存储已超过配额：已用约 $((used_kb / 1024))MB，配额 ${quota_gb}GB。服务照常启动、不会删数据；请到「系统设置 → 存储清理」清理，或把 PANGHU_STORAGE_QUOTA_GB 调大后重启。"
    elif [ "$quota_kb" -gt 0 ] && [ $((used_kb * 10)) -ge $((quota_kb * 9)) ]; then
        echo "[docker-entrypoint] 存储快满了：已用约 $((used_kb / 1024))MB，配额 ${quota_gb}GB（已超 90%）。建议到「系统设置 → 存储清理」清理，或把 PANGHU_STORAGE_QUOTA_GB 调大。"
    fi
fi

# Populate operator-extensible directories if mounted empty, without overwriting user edits
for dir in roles skills tools agents knowledge_base; do
    mkdir -p "$APP_ROOT/$dir"
    if [ -d "$SEED_ROOT/$dir" ]; then
        cp -rn "$SEED_ROOT/$dir/." "$APP_ROOT/$dir/" 2>/dev/null || true
    fi
done

# Detect whether caller explicitly passed -config / --config
HAS_CONFIG_FLAG=0
for arg in "$@"; do
    case "$arg" in
        -config|--config|-config=*|--config=*)
            HAS_CONFIG_FLAG=1
            break
            ;;
    esac
done

if [ "$HAS_CONFIG_FLAG" -eq 0 ]; then
    # Keep config.yaml inside the mounted /app/config directory via symlink so atomic
    # os.Rename saves work cleanly without single-file bind-mount EBUSY errors, while
    # configDir-relative paths (roles, skills, tools, agents, data/tls) stay under /app.
    if [ -f "$APP_ROOT/config.yaml" ] && [ ! -L "$APP_ROOT/config.yaml" ]; then
        CONFIG_TARGET="$APP_ROOT/config.yaml"
    else
        PERSISTED_CONFIG="$APP_ROOT/config/config.yaml"
        if [ ! -f "$PERSISTED_CONFIG" ]; then
            cp "$APP_ROOT/config.example.yaml" "$PERSISTED_CONFIG"
            chmod 600 "$PERSISTED_CONFIG" 2>/dev/null || true
            echo "[docker-entrypoint] Initialized $PERSISTED_CONFIG from config.example.yaml"
        fi
        ln -sfn "$PERSISTED_CONFIG" "$APP_ROOT/config.yaml"
        CONFIG_TARGET="$APP_ROOT/config.yaml"
    fi
    # panghusec-server only accepts the long form: --config (single-dash is rejected
    # as an unknown argument and the container exits immediately).
    set -- --config "$CONFIG_TARGET" "$@"
fi

exec /usr/local/bin/panghusec-server "$@"
