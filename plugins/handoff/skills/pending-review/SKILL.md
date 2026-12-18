---
name: pending-review
description: Use when the user wants to review, sort, group, or prune their queue of pending handoffs rather than create a new one. Triggers include "整理待辦", "盤點", "整理 pending", "看一下待辦", "哪些可以退場", "重新分類", "review pending", "triage my queue", "what should I work on", or asking which queued items relate to each other.
---

# Pending Queue Review

This skill governs the *pending queue* — the central file of handoff messages awaiting pickup. It is the counterpart to the `handoff` skill:

| | `handoff` | `pending-review` (this skill) |
|---|---|---|
| Trigger | "I'm wrapping up" | "I want to tidy up" |
| Acts on | One new entry | The whole queue |
| Writes | Appends one entry | Regroups, retires, annotates |

They are deliberately separate because forcing a review through the handoff flow would mean triggering a handoff just to sort a list. They share no code — only the entry format, which lives in `<PENDING_DIR>/_format.md` (authoritative if present) or follows the template in the `handoff` skill.

## Step 0: Resolve paths and get the time

```bash
date "+%Y-%m-%d %H:%M %Z"
```

Resolve `PENDING_FILE` from the user's `CLAUDE.md` (see the `handoff` skill's `references/user-config.md`). If `<PENDING_DIR>/_format.md` exists, read it and follow it — it is authoritative and defines the fields you are about to reason over.

## Step 1: Read the whole file before proposing anything

Read `PENDING_FILE` in full. Do not work from the index block — it is generated output and may lag the entries.

Count entries mechanically, never by eye:

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/tools/pending_index.py" --path "<PENDING_FILE>" --check
```

## Step 2: Build the dependency view from what is already written

The relationships are already in the file — they sit inside the `Prerequisite` and `Linked` cells of individual entries. Extracting them requires no new input from the user.

For each entry, extract:

- `Prerequisite` — what it waits on. If the text names another entry (by title fragment, workspace path, or deliverable), that is an edge: **this entry is blocked by that one**
- `Linked` — declared sibling relationships
- `Deadline` — a date, which orders everything
- `Workspace` — shared workspace is weak evidence of relatedness

Then report, in this order:

1. **Deadline-bound**, sorted by date — these have externally imposed order
2. **Chains** — "finishing A unblocks B (and C)". State the unlock count; it is the strongest argument for what to do first
3. **Blocked** — each with `waiting on: <what it waits on>` (renders `等：` in zh-TW), so the user can see at a glance what is *not* actionable
4. **Independent singletons** — grouped by `Next` mover (`AI` first: what can start without the user), topic as a secondary tag

Surface structure instead of shortening the list; do not hide entries. Hiding entries makes the output cleaner while leaving the difficulty of seeing relationships and execution order unresolved.

## Step 3: Detect retirement candidates — propose, never move

Flag an entry as a retirement candidate when any of these holds:

| Signal | Proposed reason |
|---|---|
| Its deliverable verifiably exists | `completed` |
| A newer entry covers the same workspace and supersedes it | `superseded` |
| The user has said the work is off | `dropped` |
| Untouched for 60+ days, or self-labelled "low priority" / "after <month>" | ask — may be `dropped`, may just be slow |

The index automatically marks entries that are overdue (deadline passed; zh `已過`) or long-idle (no deadline, work dated 60+ days ago; zh `久放`), counting them as retirement candidates (zh `待確認去留`) in its header line. Start from those labels, but verify each against the entry itself: labels are computed from dates, not from whether the work moved. For long-idle entries with no deadline, `<PENDING_DIR>/someday.md` (if present) is a parking place that is not a retirement — propose parking there alongside the three reasons, and move only on approval.

**Before proposing `completed`, pass the completion gate**: run `ls` or `grep` to confirm the artifact exists, confirm it carries no pending markers ("TODO", "FIXME", "DRAFT", "PENDING", "UNCONFIRMED", "待確認", "待審", "尚未查證", "⬜"), and **paste the command and its output** into your report so a missing evidence column is immediately visible. A completion claim with no command output is a guess and must not be presented as fact. Filenames, directory names, file sizes, and mtimes are clues about content, not content itself.

**Never cut an entry out on your own initiative.** Retirement is destructive to the user's queue: present the candidates with evidence and let them decide. On approval, move each whole entry to `<PENDING_DIR>/archive/YYYY-MM.md`, prefixed `## Exit reason: <completed|superseded|dropped> — <one line>` (or `## 離開原因：` in zh-TW files).

## Step 4: Rebuild the index (mandatory whenever entries or titles changed)

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/tools/pending_index.py" --path "<PENDING_FILE>"
python3 "${CLAUDE_PLUGIN_ROOT}/tools/pending_index.py" --path "<PENDING_FILE>" --check
```

Order matters: edit entries → retire → **then** rebuild. Rebuilding first leaves the index describing a file that no longer exists in that shape. Rebuilding the index ensures all navigation links match entry titles after any edit or retirement. Paste the tool's output as evidence.

## Output discipline

- **One decision point per reply.** If several things need the user's ruling, rank them and ask only the most consequential; write the rest into the report rather than listing them in chat
- **No countdowns, no alarm symbols.** Deadlines are stated as dates. "3 days left" is computed at write time and is wrong tomorrow; a resident document is a clock the user consults, not an alarm that interrupts them
- Report the queue as a table, not prose
- Do not report line counts or file sizes — they go stale and nobody reads them
