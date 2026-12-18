#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
    echo "Usage: $0 <path-to-pending-file>" >&2
    exit 2
fi

TARGET="$1"
if [ ! -f "$TARGET" ]; then
    echo "Error: file not found: $TARGET" >&2
    exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NEW_SCRIPT="$TOOLS_DIR/pending_index.py"
REPO_ROOT="$(cd "$TOOLS_DIR/../../.." && pwd)"

OLD_SCRIPT="$(mktemp -t pending_index_old.XXXXXX.py)"
OLD_OUT="$(mktemp -t pending_old_out.XXXXXX.md)"
NEW_OUT="$(mktemp -t pending_new_out.XXXXXX.md)"

cleanup() {
    rm -f "$OLD_SCRIPT" "$OLD_OUT" "$NEW_OUT"
}
trap cleanup EXIT

# Extract old script from main
git -C "$REPO_ROOT" show main:plugins/handoff/tools/pending_index.py > "$OLD_SCRIPT"

# Copy target file to temp copies
cp "$TARGET" "$OLD_OUT"
cp "$TARGET" "$NEW_OUT"

# Run old script on OLD_OUT
python3 "$OLD_SCRIPT" --path "$OLD_OUT" >/dev/null 2>&1

# Run new script on NEW_OUT
python3 "$NEW_SCRIPT" --path "$NEW_OUT" >/dev/null 2>&1

# Compare outputs
if cmp -s "$OLD_OUT" "$NEW_OUT"; then
    echo "IDENTICAL"
    exit 0
else
    # Print diff stat only, never file content
    diff -u "$OLD_OUT" "$NEW_OUT" | diffstat || diff -u "$OLD_OUT" "$NEW_OUT" | grep -E '^(\+\+\+|---|@@)'
    exit 1
fi
