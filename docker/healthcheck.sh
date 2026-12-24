#!/usr/bin/env bash
set -euo pipefail

CONFIG_FILE="${PANGHU_ROOT:-${CYBERSTRIKE_ROOT:-/app}}/config.yaml"
PORT="${PANGHU_PORT:-${CYBERSTRIKE_PORT:-}}"

if [ -z "$PORT" ] && [ -f "$CONFIG_FILE" ]; then
    PORT="$(awk '
        /^server:[[:space:]]*$/ { in_server=1; next }
        in_server && /^[^[:space:]#]/ { in_server=0 }
        in_server && /^[[:space:]]+port:[[:space:]]*[0-9]+/ {
            sub(/^[[:space:]]+port:[[:space:]]*/, "", $0)
            sub(/[[:space:]#].*$/, "", $0)
            print $0
            exit
        }
    ' "$CONFIG_FILE" 2>/dev/null || true)"
fi

PORT="${PORT:-8080}"

curl -fsSk --max-time 4 "https://127.0.0.1:${PORT}/" >/dev/null 2>&1 || \
    curl -fsS --max-time 4 "http://127.0.0.1:${PORT}/" >/dev/null 2>&1
