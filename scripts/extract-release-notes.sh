#!/usr/bin/env bash
# Extract release notes for a given version tag (e.g. v1.8.3) from CHANGELOG.md.
# Exits 0 and prints formatted markdown when a matching section exists; exits 0 with
# empty stdout when no matching section is found so callers can fall back to --generate-notes.
set -euo pipefail

TAG="${1:-}"
REPO="${2:-yunper-wang/PanghuSec}"
PREV_TAG="${3:-}"
CHANGELOG_FILE="${CHANGELOG_FILE:-CHANGELOG.md}"

if [ -z "$TAG" ] || [ ! -f "$CHANGELOG_FILE" ]; then
    exit 0
fi

VERSION_NO_V="${TAG#v}"

EXTRACTED="$(awk -v tag="$TAG" -v ver="$VERSION_NO_V" '
    function matches_header(line) {
        if (line !~ /^##[[:space:]]+/) return 0
        # Match e.g. "## 2026-12-02 · v1.8.3 ...", "## v1.8.3 ...", "## [1.8.3] ..."
        pattern_v = "(^|[^0-9A-Za-z._-])v" ver "([^0-9A-Za-z._-]|$)"
        pattern_raw = "(^|[^0-9A-Za-z._-])" ver "([^0-9A-Za-z._-]|$)"
        gsub(/\./, "\\.", pattern_v)
        gsub(/\./, "\\.", pattern_raw)
        return (line ~ pattern_v) || (line ~ pattern_raw)
    }
    /^##[[:space:]]+/ {
        if (found) exit
        if (matches_header($0)) {
            found = 1
            sub(/^##[[:space:]]+/, "## ")
            print $0
            next
        }
    }
    found { print }
' "$CHANGELOG_FILE")"

# Trim leading/trailing blank lines
EXTRACTED="$(printf '%s\n' "$EXTRACTED" | awk '
    NF { first = (first ? first : NR); last = NR }
    { lines[NR] = $0 }
    END {
        if (first) {
            for (i = first; i <= last; i++) print lines[i]
        }
    }
')"

if [ -z "$EXTRACTED" ]; then
    exit 0
fi

printf '%s\n' "$EXTRACTED"

if [ -n "$PREV_TAG" ] && [ "$PREV_TAG" != "$TAG" ]; then
    printf '\n**完整变更对比**: https://github.com/%s/compare/%s...%s\n' "$REPO" "$PREV_TAG" "$TAG"
fi
