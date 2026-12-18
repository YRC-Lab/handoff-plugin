#!/bin/sh
exec python3 -I -c '
import sys, os, json, time
from datetime import datetime, timezone

try:
    raw = sys.stdin.read()
    if not raw.strip():
        sys.exit(0)
    data = json.loads(raw)
    sid = data.get("session_id")
    if not sid:
        sys.exit(0)

    cfg_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    state_file = os.path.join(cfg_dir, "handoff-watcher", "state", f"{sid}.json")

    if not os.path.isfile(state_file):
        sys.exit(0)

    now_ts = time.time()
    mtime = os.path.getmtime(state_file)
    if (now_ts - mtime) > 7200:
        sys.exit(0)

    with open(state_file, "r", encoding="utf-8") as f:
        st = json.load(f)

    updated_at = st.get("updatedAt")
    if updated_at:
        try:
            udt = datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
            if (now_ts - udt.timestamp()) > 7200:
                sys.exit(0)
        except Exception:
            pass

    status = st.get("status")
    if status in ("busy", "idle") or not status:
        sys.exit(0)

    if status == "handed_off":
        print("handed off")
        sys.exit(0)

    if status == "sent":
        print("report reminder sent" if (st.get("lastSent") or {}).get("kind") == "remind" else "handoff sent")
        sys.exit(0)

    if status == "armed":
        fire_at = st.get("fireAt")
        if not fire_at:
            sys.exit(0)
        try:
            dt = datetime.fromisoformat(fire_at.replace("Z", "+00:00"))
            now_dt = datetime.now(timezone.utc)
            diff_secs = (dt - now_dt).total_seconds()
            mins = max(0, int(round(diff_secs / 60.0)))
        except Exception:
            sys.exit(0)

        kind = st.get("fireKind")
        ctx = st.get("contextPercent")
        if kind == "context" and ctx is not None:
            print(f"handoff in {mins}m (ctx {ctx}%)")
        else:
            print(f"handoff in {mins}m")
        sys.exit(0)

except Exception:
    sys.exit(0)
'
