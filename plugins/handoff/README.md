# handoff plugin

Hands a conversation off to the next session, and keeps a central queue of handoffs waiting to be picked up.

## What's in it

| Path | What |
|---|---|
| `skills/handoff/` | Write the handoff document, print the copy-paste message, append to the queue, rebuild the index |
| `skills/pending-review/` | Review the queue itself: group, show dependencies, propose retirements |
| `tools/pending_index.py` | Generates the clickable index inside the queue file (idempotent; `--check` for CI) |

Two skills, not one, because "I'm wrapping up" and "I want to tidy up" are different moments. Merging them would force a handoff just to sort a list.

## Install

```
/plugin install handoff --marketplace <owner>/<repo>
```

Or symlink it into `~/.claude/plugins/` for local use.

## Configure

Everything is optional — with no configuration the skill infers the workspace from the conversation and writes to `<WORKSPACE_ROOT>/_handoffs/`.

To pin it down, add to your `CLAUDE.md`:

```markdown
## Handoff skill configuration

- WORKSPACE_ROOT: ~/projects/example/
- HANDOFF_DIR: <WORKSPACE_ROOT>/_handoffs/
- PENDING_FILE: <WORKSPACE_ROOT>/_handoffs/pending.md
```

Full list of variables: [skills/handoff/references/user-config.md](skills/handoff/references/user-config.md).

`tools/pending_index.py` resolves its target in this order: `--path` → `$PENDING_FILE` → `$CLAUDE_DATA_ROOT/_handoffs/pending.md` → `_handoffs/pending.md` relative to the working directory. If none of those resolve, it exits with the commands you could run instead.

### Optional: topic grouping

Each index line carries a topic tag (the main grouping is the `Next` mover field: `AI` / `User` / `External`). Topic rules are yours, not the plugin's — put them in `_topics.json` beside your pending file:

```json
[
  {"name": "Docs",    "keywords": ["documentation", "guide"], "prefixes": ["docs/"]},
  {"name": "Tooling", "keywords": ["script", "pipeline"],    "prefixes": ["tools/"]}
]
```

`keywords` match the entry title, `prefixes` match its workspace path; title matches win. Without this file every entry lands in "Other" and the index still works — you just get one flat group. A malformed file warns and falls back to no grouping rather than failing the handoff.

## Queue layout

```
<PENDING_DIR>/
├── pending.md          # waiting to be picked up, newest first, with a generated index
├── _topics.json        # optional; topic grouping rules
└── archive/YYYY-MM.md  # retired from the queue, tagged completed / superseded / dropped
```

An entry leaves the queue with a reason, never just "started": `completed`, `superseded`, or `dropped`. Starting is not leaving — if a session finishes only part of an entry, the old one is archived as `superseded` and the remainder goes back into the queue as a new entry.

## First run

The first handoff saves defaults for three settings and finishes without waiting: the language of handoff documents (this also picks English or Traditional Chinese labels for a new pending file), whether handoff-watcher runs, and the watcher's idle minutes and context threshold. At the end of that reply it lists the three with the saved values; reply to change any of them. `tools/setup.py` saves through `claude plugin configure`, so the answers live in Claude Code's plugin settings and are not asked again. Change them later with `/plugin configure handoff@<marketplace>`. Details: [skills/handoff/references/first-run-setup.md](skills/handoff/references/first-run-setup.md).

If `PENDING_FILE` doesn't exist, the skill creates it at the default path and tells you where. Already have your own queue layout? Point `PENDING_FILE` at it.

At first run, the skill also mentions — once, in passing, never blocking — that a visible session label in your status line makes cross-session messaging (`ListAgents`/`SendMessage`) much easier to route. This is unrelated to the handoff flow itself and has no bundled implementation; see [skills/handoff/references/session-identifier.md](skills/handoff/references/session-identifier.md) for the general shape if you want to build one.

## Built-in completion gate

Before recording anything as done, the skill runs `ls`/`grep` to confirm the artifact exists and pastes the command output into the handoff. Chronology, self-declarations, and filenames are not evidence. This lives in the skill rather than in a user's `CLAUDE.md` because a handoff that misreports finished work causes the next session to skip real work.

## Version

v3.0.0 — merged the former separate language skills into a single unified skill with output language following user preference.
