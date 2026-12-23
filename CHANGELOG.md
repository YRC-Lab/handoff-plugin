# Changelog

## handoff-watcher 0.5.0 — 2026-12-23

- handoff-watcher: new worker option `statePattern` (empty by default: nothing changes). A worker whose answer ends with a `done` or `wait` state line gets no timer and no prompt; `todo` or no state line gets `reminderPrompt` once after `idleDelayMinutes`, whether or not the answer has a report.
- handoff-watcher: with `statePattern` set, the state file has a `paneState` field for workers (`done`, `todo`, `wait` or `null`).

## handoff 3.5.1, handoff-watcher 0.4.1 — 2026-12-18

Windows support (#1, reported by a lab student) and first-run setup after switching marketplaces (#3).

- handoff: tools run through `tools/py`, which uses the first Python 3 that really runs (`python3`, `python`, `py -3`) and skips the Microsoft Store `python3` stub; when none runs it exits 127 with install steps. Skills no longer call `python3` directly. The launcher sets `PYTHONUTF8=1` so non-ASCII paths print on Windows consoles.
- handoff: first-run setup no longer picks a disabled older install after switching marketplaces (#3); it uses the enabled `handoff` from its own marketplace and the watcher from the same one.
- handoff: `setup.py` finds `claude` with `shutil.which`, which resolves `claude.exe` / `claude.cmd` on Windows.
- handoff-watcher: background tasks are counted from the transcript through the mod file API; no Python needed.
- handoff-watcher: state file write, rename and week-old cleanup use the mod file API instead of `/bin/sh` and `find -delete`.
- handoff-watcher: on native Windows the event log is appended through a conditional file write (rotates to `.1` past 2 MiB) and a configurable environment variable is read with `cmd /c set`; elsewhere both still use `/bin/sh`.
- handoff-watcher: the config folder falls back to `USERPROFILE/.claude` when `HOME` is unset.
- README: Windows requirements (Git for Windows, a real Python 3, how to turn off the Store aliases); the zh-TW README's limits section is now in Chinese.

## 3.5.0 — 2026-12-18 (first public release, YRC-Lab/handoff-plugin)

- Marketplace renamed to `handoff-plugin`; install with `handoff@handoff-plugin`. README.md is now Traditional Chinese; the English README moved to README.en.md.
- English-first release; built-in en and zh-TW label sets; default pending file moved to _handoffs/pending.md.
- handoff 3.5.0: first-run setup saves language and watcher settings once (tools/setup.py, through `claude plugin configure`) and never delays the handoff; the skill finds its tools without `${CLAUDE_PLUGIN_ROOT}` (Codex, Antigravity); index commands always pass `--path`.
- handoff-watcher 0.4.0: writes a per-session state file for status lines ($CLAUDE_CONFIG_DIR/handoff-watcher/state/<session id>.json) with an example status line script.

## 3.3.1 — 2026-09-26

- Generalized model suggestion criteria: reference user configuration in CLAUDE.md instead of hardcoded skill names.

## 3.3.0 — 2026-09-26

- Grouped pending index by next mover (`AI` / `User` / `External`), listing AI-actionable items first.
- Added chronological timeline views and candidate markers for expired or stale entries.
- Enhanced dependency tracking by matching `[[#title]]` links in prerequisite fields.

## 3.2.0 — 2026-09-04

- Required `grep` verification when registering entries to the queue and added `--audit` check.
- Added direct jump links to handoff documents and creation dates in index entries.
- Added guidance on session identifiers for multi-session terminal environments.

## 3.1.0 — 2026-09-04

- Added `--audit` invariant check for index integrity.
- Externalized topic grouping configuration to `_topics.json`.
- Fixed duplicate group output and code fence parsing edge cases in index generation.

## 3.0.0 — 2026-09-03

- Unified multilingual skills into a single English-instruction skill with output language following user preference.
- Introduced built-in completion gate requiring observable command output before marking work complete.
- Added `pending-review` skill for queue triage and retirement.
