#!/usr/bin/env bash
# PanghuSec Burp extension — Maven build (recommended for developers/CI).
#
# Requires JDK 11+ and Maven on PATH; Maven downloads the compile-only
# Burp Extender API from Maven Central, so no local Burp install is
# needed. This script deliberately does not download a Maven toolchain
# itself — install Maven through your OS package manager instead.
# Output: dist/panghusec-burp-extension.jar
set -euo pipefail

EXT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="$EXT_DIR/dist"

if ! command -v mvn >/dev/null 2>&1; then
    echo "Maven (mvn) not found on PATH." >&2
    echo "Install Maven 3.9+ and JDK 11+, or use ./build.sh with a local Burp API jar." >&2
    exit 1
fi

echo "[*] Building with Maven..."
(cd "$EXT_DIR" && mvn -q -DskipTests package)

mkdir -p "$DIST_DIR"
cp "$EXT_DIR/target/panghusec-burp-extension.jar" "$DIST_DIR/panghusec-burp-extension.jar"

echo "[+] Done: $DIST_DIR/panghusec-burp-extension.jar"
echo "    Load it in Burp Suite via Extensions > Installed > Add (type: Java)."
