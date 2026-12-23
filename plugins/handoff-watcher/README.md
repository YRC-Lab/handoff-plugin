# handoff-watcher

A Claude Code mod that asks the model to run a handoff (`Skill(handoff:handoff)`) at the right moment, instead of waiting for you to remember:

- **Idle**: the conversation has been idle for about 50 minutes and the prompt cache is about to expire.
- **Context**: context use passed a threshold (a one-time notice at 39%, a note on every message from 40%, a stop note from 60%, with shorter idle waits).
- **Usage limit**: the 5-hour or 7-day usage limit reached 95% (once per limit window).
- **Background work**: background tasks are still pending near the end of the cache window; the model is asked to check them first.

It does nothing when a handoff already ran since you last spoke (the handoff skill, a hand-written handoff file, or an index command), and it never sends a second handoff for the same idle period.

## Options

Every number, pattern and prompt is an option. The mechanism is the plugin manifest's `userConfig` (in `.claude-plugin/plugin.json`): each field shows as a row in `/config`, is stored in user settings under `pluginConfigs["handoff-watcher@<marketplace>"].options` (`claude plugin configure handoff-watcher@<marketplace> --values-stdin` writes it from a script), and reaches the mod as the `options` argument of `register`. A mod receives no other configuration (no environment access by literal name from options, no files), so there is no environment-variable fallback. An empty, missing or invalid value falls back to the default.

Main options (defaults in parentheses): `idleDelayMinutes` (50), `cacheTtlMinutes` (60), `contextNoticePercent` / `contextHandoffPercent` / `contextStopPercent` (39 / 40 / 60), `contextHandoffIdleMinutes` / `contextStopIdleMinutes` (3 / 1), `quotaLimitPercent` (95), `minTokens` (60000), `bgGraceMinutes` / `bgRecheckMinutes` (55 / 5), `handoffSkillPattern`, `handoffFilePattern`, `handoffCommandPattern`, `handoffCommandExcludePattern`, `locale` and `timeZone` (empty: the system's), `eventLog` (true).

Prompt texts: `idlePrompt`, `contextPrompt`, `quotaPrompt`, `backgroundPrompt`, `reminderPrompt`, and the context notes `noticeNote`, `handoffNote`, `stopNote`, plus the pieces of the usage-limit text (`quotaWhat`, `quotaReset`, ...). Templates take `{placeholders}` named in each option's description, so you can supply your own wording or language.

### Worker mode (off by default)

For setups where a coordinator starts worker conversations. Set `workerEnvVar` to the name of an environment variable that marks a worker (set and not `0`). Then: any prompt arms a worker, a worker that has reported (its answer matches `reportPattern`) is left alone, and a worker idle without a report gets `reminderPrompt` once per assignment instead of a handoff. A value of `roleEnvVar` listed in `nonWorkerRoles` (comma-separated) is never a worker. `workerContextSuffix` is added to the context prompt for workers.

### State line (off by default)

A report marker does not say whether a worker is finished. Set `statePattern` to let the worker say so, for example `^WORKER-STATE:\s*(done|todo|wait)\b`, and tell your workers to end every answer with such a line. Only the last non-empty line counts (not a quoted line, not one inside a code block); capture group 1 must be `done`, `todo` or `wait`.

- `done` or `wait`: no timer and no prompt of any kind.
- `todo`, or no state line: after `idleDelayMinutes` the worker gets `reminderPrompt` once per assignment, even if its answer has a report. Past the context handoff threshold it gets the context handoff instead.

The default `reminderPrompt` speaks of a report, so set it to ask for your state line too. An empty or invalid pattern leaves the feature off. Workers only; other conversations are unaffected.

## Status line

When `stateFile` is true (the default), the watcher writes its state to `$CLAUDE_CONFIG_DIR/handoff-watcher/state/<session id>.json` (`~/.claude/handoff-watcher/state/<session id>.json` when unset):

```json
{
  "version": 1,
  "sessionId": "sid-1",
  "updatedAt": "2026-11-24T10:00:00.000Z",
  "status": "busy" | "armed" | "sent" | "handed_off" | "idle",
  "fireAt": "2026-11-24T10:50:00.000Z" | null,
  "fireKind": "idle" | "context" | "remind" | null,
  "contextPercent": 41 | null,
  "thresholds": { "notice": 39, "handoff": 40, "stop": 60 },
  "lastSent": { "kind": "idle", "at": "..." } | null,
  "paneState": "done" | "todo" | "wait" | null   // only for a worker with statePattern set
}
```

The script `examples/statusline.sh` reads session JSON from stdin and prints a short segment (`handoff in 42m`, `handoff in 3m (ctx 45%)`, `handed off`, `handoff sent`), or nothing when busy/idle/missing or older than 2 hours.

To append it to an existing `statusLine` command:

```sh
hw=$(sh /path/to/examples/statusline.sh)
[ -n "$hw" ] && echo "$hw"
```

## Event log

Each decision (armed, skipped and why, sent) is appended as one JSON line to `$CLAUDE_CONFIG_DIR/daemon/handoff-watcher.jsonl`: time, session id, event name and numbers, never conversation content. Set `eventLog` to false to turn it off.

## Requirements

None beyond Claude Code with mod support. Background tasks are counted by reading the session transcript through the mod file API (no Python). On macOS, Linux and WSL the event log is appended with `/bin/sh`; on native Windows it is written through the mod file API, and a log past 2 MiB moves to `handoff-watcher.jsonl.1`.

## Develop

`claude plugin test .` runs the tests; `claude plugin validate .` checks the manifest.
