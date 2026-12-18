# Claude Handoff Plugin

A Claude Code plugin that compresses a conversation into a structured handoff document the next session can resume from with zero context loss. It maintains a central queue of pending tasks awaiting pickup, complete with an automatically updated, clickable index. Two complementary skills handle handoffs during wrap-up and queue triage during planning without conflating the two workflows.

## Install

In Claude Code:

```
/plugin marketplace add YRC-Lab/handoff-plugin
/plugin install handoff@handoff-plugin
/plugin install handoff-watcher@handoff-plugin
```

Or from a shell:

```bash
claude plugin marketplace add YRC-Lab/handoff-plugin
claude plugin install handoff@handoff-plugin
claude plugin install handoff-watcher@handoff-plugin
```

Restart Claude Code afterwards. `handoff-watcher` is optional; it starts a handoff for you when a conversation sits idle (see [its README](plugins/handoff-watcher/README.md)).

## Configuration

Everything is optional. With no configuration, the skill infers the workspace from the conversation and writes handoff documents to `<WORKSPACE_ROOT>/_handoffs/`.

To pin it down, add to your `CLAUDE.md`:

```markdown
## Handoff skill configuration

- WORKSPACE_ROOT: ~/projects/example/
- HANDOFF_DIR: <WORKSPACE_ROOT>/_handoffs/
- PENDING_FILE: <WORKSPACE_ROOT>/_handoffs/pending.md
```

Full variable list: [references/user-config.md](plugins/handoff/skills/handoff/references/user-config.md).

`tools/pending_index.py` resolves its target in this order: `--path` → `$PENDING_FILE` → `$CLAUDE_DATA_ROOT/_handoffs/pending.md` → `_handoffs/pending.md` relative to the working directory. If none resolve, it exits with the commands you could run instead.

### Optional: topic grouping

Each index line carries a topic tag (the main grouping is the `Next` mover field: `AI` / `User` / `External`). The topic rules are yours, not the plugin's — put them in `_topics.json` beside your pending file:

```json
[
  {"name": "Docs",    "keywords": ["documentation", "guide"], "prefixes": ["docs/"]},
  {"name": "Tooling", "keywords": ["script", "pipeline"],    "prefixes": ["tools/"]}
]
```

`keywords` match the entry title, `prefixes` match its workspace path; title matches win. Without this file, every entry lands in "Other" and the index still works as a flat list.

## The pending file and index

```
<PENDING_DIR>/
├── pending.md          # waiting to be picked up, newest first, with a generated index
├── _topics.json        # optional; topic grouping rules
└── archive/YYYY-MM.md  # retired from the queue, tagged completed / superseded / dropped
```

An entry leaves the queue with an explicit exit reason: `completed`, `superseded`, or `dropped`. Starting is not leaving — if a session finishes only part of an entry, the old one is archived as `superseded` and the remainder goes back into the queue as a new entry.

### Built-in completion gate

Before recording anything as done, the skill runs `ls`/`grep` to confirm the artifact exists and pastes the command output into the handoff. Chronology, self-declarations, and filenames are not evidence. This lives in the skill rather than in a user's `CLAUDE.md` so that anyone installing it gets the guarantee.

### Verifying the index

```bash
sh plugins/handoff/tools/py pending_index.py --check   # is the index current?
sh plugins/handoff/tools/py pending_index.py --audit   # is the index correct?
```

These answer different questions. `--check` compares the file against a freshly computed index — the tool against itself — so it cannot detect that the *generator* is wrong. `--audit` asserts invariants about the output instead: every entry indexed exactly once per section, no entry duplicated within a section, and no back-link written inside a handoff message's code fence.

## Other agents (Codex, Antigravity)

The skills are plain `SKILL.md` files, so agents that read skills can use them. Those agents do not substitute `${CLAUDE_PLUGIN_ROOT}`; the skill then finds its tools two folders up from its `SKILL.md`. First-run setup saves nothing there (it uses Claude Code's plugin settings); put your language in `AGENTS.md` instead. handoff-watcher is a Claude Code mod and runs only in Claude Code.

## Works well with

- **handoff-watcher** (in this repo). Asks for a handoff when the conversation has been idle long enough that the prompt cache is about to expire, or when context use passes a threshold. In the author's logs it sent 30 idle handoffs and 29 were completed; most sessions that ended with a handoff got it from the watcher, not from memory.
- **A status line** that shows context use and the time left before the prompt cache expires, so you can see when a handoff is due. handoff-watcher writes its own state (next trigger time, threshold, handed off or not) to a small JSON file any status line can read; see the watcher's README, section "Status line", for the format and an example script.
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** (MIT, by Lauren Tan). The author uses it alongside handoff: `sharpen` to tighten the next prompt, `show-me-your-work` to keep a decision trail that a handoff document can link to. It is a workflow the author likes, not a dependency, and its effect on handoffs has not been measured.

## Known limitations

- Needs Claude Code with plugin support; `handoff-watcher` additionally needs a version that loads mods (`hooks.json` with `modules`). Tested on Claude Code 2.1.352.
- The handoff tools need Python 3.8+ (standard library only). They run through `tools/py`, which tries `python3`, `python`, then `py -3` and uses the first that really runs.
- The index uses `[[#heading]]` links. They are clickable in editors that support wiki links (for example Obsidian) and plain text elsewhere.
- Tested on macOS. Linux: not tested. Windows: covered by automated tests only. Claude Code runs commands through Git Bash there, so install Git for Windows. `python3` is often a Microsoft Store stub that prints "Python was not found"; the launcher skips it. If no Python is installed, install it from python.org and turn off the python.exe / python3.exe aliases under Settings > Apps > Advanced app settings > App execution aliases.
- `handoff-watcher` submits prompts on your behalf while you are away. It never runs while a handoff already happened since you last spoke, and every decision is logged to `$CLAUDE_CONFIG_DIR/daemon/handoff-watcher.jsonl` without conversation content.

## License

MIT
