#!/usr/bin/env bash
# PanghuSec Burp extension — offline build with a plain JDK.
#
# Use this when Maven/Gradle cannot reach Maven Central: place Burp's
# burp-extender-api.jar in lib/ (compile-time only; Burp provides the
# interfaces at runtime) and run ./build.sh. Output:
#   dist/panghusec-burp-extension.jar
set -euo pipefail

EXT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_JAR="$EXT_DIR/lib/burp-extender-api.jar"
CLASSES_DIR="$EXT_DIR/.build/classes"
DIST_DIR="$EXT_DIR/dist"
JAR_OUT="$DIST_DIR/panghusec-burp-extension.jar"

if [[ ! -f "$API_JAR" ]]; then
    echo "Missing compile-time Burp API jar: $API_JAR" >&2
    echo "Copy burp-extender-api.jar from your Burp installation into lib/, e.g.:" >&2
    echo "  mkdir -p lib && cp /path/to/burp-extender-api.jar lib/" >&2
    exit 1
fi
for tool in javac jar; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "Missing JDK tool: $tool (JDK 11+ required)" >&2
        exit 1
    fi
done

rm -rf "$EXT_DIR/.build" "$DIST_DIR"
mkdir -p "$CLASSES_DIR" "$DIST_DIR"

# Collect sources into an array so paths with spaces survive.
mapfile -t SOURCES < <(find "$EXT_DIR/src/main/java" -name '*.java' | sort)
if [[ ${#SOURCES[@]} -eq 0 ]]; then
    echo "No Java sources found under src/main/java" >&2
    exit 1
fi

echo "[*] Compiling ${#SOURCES[@]} sources (release 11)..."
javac -encoding UTF-8 --release 11 -cp "$API_JAR" -d "$CLASSES_DIR" "${SOURCES[@]}"

echo "[*] Packaging $JAR_OUT ..."
jar --create --file "$JAR_OUT" --main-class burp.BurpExtender -C "$CLASSES_DIR" .

echo "[+] Done: $JAR_OUT"
echo "    Load it in Burp Suite via Extensions > Installed > Add (type: Java)."
