# Changelog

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
