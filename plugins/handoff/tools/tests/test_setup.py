#!/usr/bin/env python3
"""Tests for the handoff setup tool."""

import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent.parent
SETUP_PY = TOOLS_DIR / "setup.py"

FAKE_CLAUDE_CODE = """#!/usr/bin/env python3
import json
import os
import sys

config_dir = os.environ.get("CLAUDE_CONFIG_DIR", ".")
log_path = os.path.join(config_dir, "calls.log")
settings_path = os.path.join(config_dir, "settings.json")

# Exit override
if "FAKE_CLAUDE_EXIT" in os.environ:
    sys.stderr.write("fake claude error\\n")
    sys.exit(int(os.environ["FAKE_CLAUDE_EXIT"]))

args = sys.argv[1:]
stdin_content = ""
if "--values-stdin" in args:
    stdin_content = sys.stdin.read()

# Append to calls.log
with open(log_path, "a", encoding="utf-8") as f:
    f.write(json.dumps({"argv": args, "stdin": stdin_content}) + "\\n")

# Load settings
if os.path.exists(settings_path):
    try:
        with open(settings_path, "r", encoding="utf-8") as f:
            settings = json.load(f)
    except Exception:
        settings = {}
else:
    settings = {}

if len(args) >= 3 and args[0] == "plugin" and args[1] == "configure" and "--values-stdin" in args:
    plugin_id = args[2]
    values = json.loads(stdin_content) if stdin_content else {}
    plugin_configs = settings.setdefault("pluginConfigs", {})
    plugin_cfg = plugin_configs.setdefault(plugin_id, {})
    options = plugin_cfg.setdefault("options", {})
    for k, v in values.items():
        if isinstance(v, str) and v.isdigit():
            options[k] = int(v)
        else:
            options[k] = v
elif len(args) >= 3 and args[0] == "plugin" and args[1] == "enable":
    plugin_id = args[2]
    enabled = settings.setdefault("enabledPlugins", {})
    enabled[plugin_id] = True
elif len(args) >= 3 and args[0] == "plugin" and args[1] == "disable":
    plugin_id = args[2]
    enabled = settings.setdefault("enabledPlugins", {})
    enabled[plugin_id] = False

with open(settings_path, "w", encoding="utf-8") as f:
    json.dump(settings, f, indent=2)
"""


class TestSetup(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.config_dir = Path(self.temp_dir.name)
        self.settings_file = self.config_dir / "settings.json"
        self.fake_claude = self.config_dir / "fake_claude.py"
        self.fake_claude.write_text(FAKE_CLAUDE_CODE, encoding="utf-8")
        self.fake_claude.chmod(self.fake_claude.stat().st_mode | stat.S_IEXEC)

        self.env = os.environ.copy()
        self.env["CLAUDE_CONFIG_DIR"] = str(self.config_dir)
        self.env["HANDOFF_CLAUDE_BIN"] = str(self.fake_claude)

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_setup(self, args, env=None):
        cmd = [sys.executable, "-I", str(SETUP_PY)] + args
        return subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            env=env or self.env,
        )

    def test_case_1_no_settings_file(self):
        """1. no settings file -> show: configured false, ids null, labels en."""
        res = self.run_setup(["show"])
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertFalse(data["configured"])
        self.assertIsNone(data["settings"])
        self.assertIsNone(data["handoff"]["id"])
        self.assertIsNone(data["watcher"]["id"])
        self.assertEqual(data["labels"], "en")

    def test_case_2_handoff_installed_no_options(self):
        """2. handoff installed, no options -> configured false."""
        initial = {
            "enabledPlugins": {
                "handoff@official": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup(["show"])
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertFalse(data["configured"])
        self.assertEqual(data["handoff"]["id"], "handoff@official")
        self.assertIsNone(data["handoff"]["language"])

    def test_disabled_older_install_is_skipped(self):
        """#3: a disabled install left from another marketplace is not chosen."""
        initial = {"enabledPlugins": {
            "handoff@claude-handoff": False, "handoff-watcher@yr-mods": False,
            "handoff@handoff-plugin": True, "handoff-watcher@handoff-plugin": True}}
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")
        data = json.loads(self.run_setup(["show"]).stdout)
        self.assertEqual(data["handoff"]["id"], "handoff@handoff-plugin")
        self.assertEqual(data["watcher"]["id"], "handoff-watcher@handoff-plugin")

    def test_watcher_from_the_same_marketplace_wins(self):
        initial = {"enabledPlugins": {
            "handoff-watcher@other": True, "handoff@handoff-plugin": True, "handoff-watcher@handoff-plugin": True}}
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")
        data = json.loads(self.run_setup(["show"]).stdout)
        self.assertEqual(data["watcher"]["id"], "handoff-watcher@handoff-plugin")

    def test_only_disabled_installs_means_not_installed(self):
        initial = {"enabledPlugins": {"handoff@claude-handoff": False}}
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")
        data = json.loads(self.run_setup(["show"]).stdout)
        self.assertIsNone(data["handoff"]["id"])

    def test_case_3_apply_both_installed(self):
        """3. apply --language zh-TW --watcher on --idle 45 --context 35 with both installed ->
        show: configured true, labels zh-TW, watcher idle 45 context 35;
        calls.log has exactly two configure calls."""
        initial = {
            "enabledPlugins": {
                "handoff@market": True,
                "handoff-watcher@market": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup([
            "apply",
            "--language", "zh-TW",
            "--watcher", "on",
            "--idle", "45",
            "--context", "35"
        ])
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertTrue(data["configured"])
        self.assertEqual(data["labels"], "zh-TW")
        self.assertEqual(data["watcher"]["idleDelayMinutes"], 45)
        self.assertEqual(data["watcher"]["contextHandoffPercent"], 35)

        # Inspect calls.log
        calls_log = self.config_dir / "calls.log"
        self.assertTrue(calls_log.exists())
        lines = [json.loads(line) for line in calls_log.read_text(encoding="utf-8").strip().splitlines()]
        configure_calls = [
            call for call in lines
            if len(call.get("argv", [])) >= 2
            and call["argv"][0] == "plugin"
            and call["argv"][1] == "configure"
        ]
        self.assertEqual(len(configure_calls), 2)

    def test_case_4_idempotent_apply(self):
        """4. same apply twice -> settings.json identical bytes after the 2nd run."""
        initial = {
            "enabledPlugins": {
                "handoff@market": True,
                "handoff-watcher@market": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        apply_args = [
            "apply",
            "--language", "zh-TW",
            "--watcher", "on",
            "--idle", "45",
            "--context", "35"
        ]
        res1 = self.run_setup(apply_args)
        self.assertEqual(res1.returncode, 0, res1.stderr)
        bytes_run1 = self.settings_file.read_bytes()

        res2 = self.run_setup(apply_args)
        self.assertEqual(res2.returncode, 0, res2.stderr)
        bytes_run2 = self.settings_file.read_bytes()

        self.assertEqual(bytes_run1, bytes_run2)

    def test_case_5_watcher_off(self):
        """5. --watcher off -> enabledPlugins[watcher id] false."""
        initial = {
            "enabledPlugins": {
                "handoff@market": True,
                "handoff-watcher@market": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup(["apply", "--language", "en", "--watcher", "off"])
        self.assertEqual(res.returncode, 0, res.stderr)

        settings = json.loads(self.settings_file.read_text(encoding="utf-8"))
        self.assertFalse(settings["enabledPlugins"]["handoff-watcher@market"])

    def test_case_6_watcher_not_installed(self):
        """6. watcher not installed, --watcher on -> exit 0, stderr has the install hint with the right marketplace."""
        initial = {
            "enabledPlugins": {
                "handoff@custom-market": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup(["apply", "--language", "en", "--watcher", "on"])
        self.assertEqual(res.returncode, 0, res.stderr)
        expected_hint = "install the watcher with: claude plugin install handoff-watcher@custom-market"
        self.assertIn(expected_hint, res.stderr)

    def test_case_7_handoff_not_installed(self):
        """7. handoff not installed -> exit 3."""
        initial = {
            "enabledPlugins": {
                "other-plugin@market": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup(["apply", "--language", "en"])
        self.assertEqual(res.returncode, 3)
        self.assertIn("handoff plugin not found in Claude Code settings", res.stderr)

    def test_case_8_fake_claude_exit_failure(self):
        """8. fake claude exits 1 -> exit 4."""
        initial = {
            "enabledPlugins": {
                "handoff@market": True
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        fail_env = self.env.copy()
        fail_env["FAKE_CLAUDE_EXIT"] = "1"
        res = self.run_setup(["apply", "--language", "en"], env=fail_env)
        self.assertEqual(res.returncode, 4)
        self.assertIn("fake claude error", res.stderr)



    def test_apply_watcher_installed_and_disabled_enables(self):
        """installed and disabled watcher with --watcher on -> plugin enable called."""
        initial = {
            "enabledPlugins": {
                "handoff@market": True,
                "handoff-watcher@market": False
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup(["apply", "--language", "en", "--watcher", "on"])
        self.assertEqual(res.returncode, 0, res.stderr)

        settings = json.loads(self.settings_file.read_text(encoding="utf-8"))
        self.assertTrue(settings["enabledPlugins"]["handoff-watcher@market"])

    def test_apply_idle_context_without_watcher_flag(self):
        """--idle/--context given without --watcher on -> configures watcher options without enable call."""
        initial = {
            "enabledPlugins": {
                "handoff@market": True,
                "handoff-watcher@market": False
            }
        }
        self.settings_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")

        res = self.run_setup(["apply", "--language", "en", "--idle", "60"])
        self.assertEqual(res.returncode, 0, res.stderr)

        settings = json.loads(self.settings_file.read_text(encoding="utf-8"))
        # Should NOT enable
        self.assertFalse(settings["enabledPlugins"]["handoff-watcher@market"])
        # Should configure options
        self.assertEqual(settings["pluginConfigs"]["handoff-watcher@market"]["options"]["idleDelayMinutes"], 60)
        self.assertNotIn("contextHandoffPercent", settings["pluginConfigs"]["handoff-watcher@market"]["options"])


if __name__ == "__main__":
    unittest.main()
