#!/usr/bin/env python3
"""First-run setup tool for the handoff skill and watcher settings."""

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def get_settings_path():
    """Return the absolute path to settings.json."""
    cfg_dir = os.environ.get("CLAUDE_CONFIG_DIR")
    if cfg_dir:
        return os.path.join(cfg_dir, "settings.json")
    return os.path.expanduser("~/.claude/settings.json")


def read_settings():
    """Read and parse settings.json. Return (path_or_none, data_dict)."""
    path = get_settings_path()
    if not os.path.exists(path):
        return None, {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return path, {}
            return path, data
    except Exception:
        return None, {}


def own_marketplace():
    """Marketplace this copy was installed from, read from its cache path
    (.../plugins/cache/<marketplace>/handoff/<version>/tools/setup.py); None when run from elsewhere."""
    parts = Path(__file__).resolve().parts
    for i in range(len(parts) - 3):
        if parts[i] == "cache" and parts[i + 2] == "handoff":
            return parts[i + 1]
    return None


def find_plugin_ids(settings_data):
    """Find the handoff and handoff-watcher plugin IDs in enabledPlugins.

    handoff: enabled entries only, so an older install left disabled after switching marketplaces is
    skipped (#3); among several, the one from this copy's own marketplace wins.
    handoff-watcher: the one from the same marketplace as that handoff, enabled or not (apply --watcher on
    turns a disabled one back on); else an enabled one; else a disabled one.
    """
    plugins = settings_data.get("enabledPlugins")
    if not isinstance(plugins, dict):
        return None, None

    def ids(name):
        return [k for k in plugins if k.split("@")[0] == name]

    handoffs = [k for k in ids("handoff") if plugins[k] is True]
    mine = f"handoff@{own_marketplace()}"
    handoff_id = mine if mine in handoffs else (handoffs[0] if handoffs else None)
    market = handoff_id.split("@", 1)[1] if handoff_id and "@" in handoff_id else None
    watchers = sorted(ids("handoff-watcher"),
                      key=lambda k: (k != f"handoff-watcher@{market}", plugins[k] is not True))
    watcher_id = watchers[0] if watchers else None
    return handoff_id, watcher_id


def build_show_data():
    """Build the configuration status dictionary."""
    settings_path, settings_data = read_settings()
    handoff_id, watcher_id = find_plugin_ids(settings_data)

    plugin_configs = settings_data.get("pluginConfigs") or {}
    if not isinstance(plugin_configs, dict):
        plugin_configs = {}

    handoff_options = {}
    if handoff_id and isinstance(plugin_configs.get(handoff_id), dict):
        opts = plugin_configs[handoff_id].get("options")
        if isinstance(opts, dict):
            handoff_options = opts

    raw_lang = handoff_options.get("language")
    language = raw_lang if raw_lang is not None else None

    configured = bool(isinstance(language, str) and len(language.strip()) > 0)
    if isinstance(language, str) and language.strip().lower().startswith("zh"):
        labels = "zh-TW"
    else:
        labels = "en"

    watcher_options = {}
    if watcher_id and isinstance(plugin_configs.get(watcher_id), dict):
        opts = plugin_configs[watcher_id].get("options")
        if isinstance(opts, dict):
            watcher_options = opts

    enabled_val = None
    if watcher_id:
        enabled_plugins = settings_data.get("enabledPlugins") or {}
        val = enabled_plugins.get(watcher_id)
        if isinstance(val, bool):
            enabled_val = val

    idle_val = watcher_options.get("idleDelayMinutes")
    if idle_val is not None:
        try:
            idle_val = int(idle_val)
        except (ValueError, TypeError):
            idle_val = None

    context_val = watcher_options.get("contextHandoffPercent")
    if context_val is not None:
        try:
            context_val = int(context_val)
        except (ValueError, TypeError):
            context_val = None

    return {
        "settings": settings_path,
        "handoff": {
            "id": handoff_id,
            "language": language,
        },
        "watcher": {
            "id": watcher_id,
            "enabled": enabled_val,
            "idleDelayMinutes": idle_val,
            "contextHandoffPercent": context_val,
        },
        "configured": configured,
        "labels": labels,
    }


def run_claude(cmd_args, stdin_data=None):
    """Execute a Claude Code CLI command with the current environment."""
    # shutil.which resolves claude.exe / claude.cmd on Windows, which a bare "claude" in argv does not.
    claude_bin = os.environ.get("HANDOFF_CLAUDE_BIN") or shutil.which("claude") or "claude"
    proc = subprocess.run(
        [claude_bin] + cmd_args,
        input=stdin_data,
        text=True,
        capture_output=True,
        env=os.environ,
    )
    if proc.returncode != 0:
        err = proc.stderr if proc.stderr else proc.stdout
        if err:
            sys.stderr.write(err)
        sys.exit(4)
    return proc


def cmd_show():
    """Print configuration as JSON and exit 0."""
    data = build_show_data()
    print(json.dumps(data, indent=2))
    sys.exit(0)


def cmd_apply(args):
    """Apply language and watcher configuration."""
    _, settings_data = read_settings()
    handoff_id, watcher_id = find_plugin_ids(settings_data)

    if not handoff_id:
        sys.stderr.write(
            "handoff plugin not found in Claude Code settings; "
            "keep the language in your CLAUDE.md or AGENTS.md instead\n"
        )
        sys.exit(3)

    # Configure handoff language
    run_claude(
        ["plugin", "configure", handoff_id, "--values-stdin"],
        json.dumps({"language": args.language}),
    )

    # Handle watcher on/off
    if args.watcher == "off":
        if watcher_id:
            run_claude(["plugin", "disable", watcher_id])
    elif args.watcher == "on":
        if not watcher_id:
            marketplace = handoff_id.split("@", 1)[1] if "@" in handoff_id else ""
            sys.stderr.write(
                f"install the watcher with: claude plugin install handoff-watcher@{marketplace}\n"
            )
        else:
            enabled_plugins = settings_data.get("enabledPlugins") or {}
            if enabled_plugins.get(watcher_id) is False:
                run_claude(["plugin", "enable", watcher_id])

    # Handle watcher timing options
    if watcher_id and (args.idle is not None or args.context is not None):
        watcher_config = {}
        if args.idle is not None:
            watcher_config["idleDelayMinutes"] = str(args.idle)
        if args.context is not None:
            watcher_config["contextHandoffPercent"] = str(args.context)
        run_claude(
            ["plugin", "configure", watcher_id, "--values-stdin"],
            json.dumps(watcher_config),
        )

    # Re-read and print show JSON
    cmd_show()


def main():
    parser = argparse.ArgumentParser(description="Handoff setup tool")
    subparsers = parser.add_subparsers(dest="subcommand")

    subparsers.add_parser("show")

    apply_parser = subparsers.add_parser("apply")
    apply_parser.add_argument("--language", required=True, help="Handoff language")
    apply_parser.add_argument("--watcher", choices=["on", "off"], default=None, help="Turn watcher on or off")
    apply_parser.add_argument("--idle", type=int, default=None, help="Watcher idle delay in minutes")
    apply_parser.add_argument("--context", type=int, default=None, help="Watcher context threshold percent")

    if len(sys.argv) == 1:
        args = parser.parse_args(["show"])
    else:
        args = parser.parse_args()

    if args.subcommand == "apply":
        cmd_apply(args)
    else:
        cmd_show()


if __name__ == "__main__":
    main()
