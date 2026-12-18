#!/bin/sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")/.." && pwd)
TMP_DIR=$(mktemp -d 2>/dev/null || mktemp -d -t 'statusline-test')
trap 'rm -rf "$TMP_DIR"' EXIT

export CLAUDE_CONFIG_DIR="$TMP_DIR/claude"
STATE_DIR="$CLAUDE_CONFIG_DIR/handoff-watcher/state"
mkdir -p "$STATE_DIR"

NOW_ISO=$(python3 -I -c 'import datetime; print(datetime.datetime.now(datetime.timezone.utc).isoformat())')
FIRE_42M=$(python3 -I -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=42)).isoformat())')
FIRE_3M=$(python3 -I -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=3)).isoformat())')
OLD_TIME=$(python3 -I -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=3)).isoformat())')

# Fixture 1: armed, idle delay (42m)
cat <<JSON > "$STATE_DIR/s-idle.json"
{
  "version": 1,
  "sessionId": "s-idle",
  "updatedAt": "$NOW_ISO",
  "status": "armed",
  "fireAt": "$FIRE_42M",
  "fireKind": "idle",
  "contextPercent": null,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": null
}
JSON

# Fixture 2: armed, context (3m, ctx 45%)
cat <<JSON > "$STATE_DIR/s-ctx.json"
{
  "version": 1,
  "sessionId": "s-ctx",
  "updatedAt": "$NOW_ISO",
  "status": "armed",
  "fireAt": "$FIRE_3M",
  "fireKind": "context",
  "contextPercent": 45,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": null
}
JSON

# Fixture 3: handed_off
cat <<JSON > "$STATE_DIR/s-handed.json"
{
  "version": 1,
  "sessionId": "s-handed",
  "updatedAt": "$NOW_ISO",
  "status": "handed_off",
  "fireAt": null,
  "fireKind": null,
  "contextPercent": null,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": null
}
JSON

# Additional fixtures: sent, busy, idle, old
cat <<JSON > "$STATE_DIR/s-sent.json"
{
  "version": 1,
  "sessionId": "s-sent",
  "updatedAt": "$NOW_ISO",
  "status": "sent",
  "fireAt": null,
  "fireKind": null,
  "contextPercent": null,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": { "kind": "idle", "at": "$NOW_ISO" }
}
JSON

cat <<JSON > "$STATE_DIR/s-busy.json"
{
  "version": 1,
  "sessionId": "s-busy",
  "updatedAt": "$NOW_ISO",
  "status": "busy",
  "fireAt": null,
  "fireKind": null,
  "contextPercent": null,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": null
}
JSON

cat <<JSON > "$STATE_DIR/s-old.json"
{
  "version": 1,
  "sessionId": "s-old",
  "updatedAt": "$OLD_TIME",
  "status": "armed",
  "fireAt": "$FIRE_42M",
  "fireKind": "idle",
  "contextPercent": null,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": null
}
JSON
touch -t 202001010000 "$STATE_DIR/s-old.json"

check() {
  sess="$1"
  expected="$2"
  actual=$(printf '{"session_id": "%s"}' "$sess" | sh "$SCRIPT_DIR/examples/statusline.sh")
  if [ "$actual" != "$expected" ]; then
    echo "FAIL: session $sess: expected '$expected', got '$actual'" >&2
    exit 1
  fi
}

check "s-idle" "handoff in 42m"
check "s-ctx" "handoff in 3m (ctx 45%)"
check "s-handed" "handed off"
check "s-sent" "handoff sent"
check "s-busy" ""
check "s-old" ""
check "s-missing" ""

echo "All statusline tests passed."
exit 0
