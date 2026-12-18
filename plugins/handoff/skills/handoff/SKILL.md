---
name: handoff
description: Use when the user wants to hand off the current conversation to a new session. Triggers include "hand off", "handoff", "wrap up", "session end", "prepare handoff", "start handoff", and the Chinese equivalents "交接", "開始交接", "準備交接", "寫交接", "交接文件", "交接出去", "進行交接", "交接給下一個", "交接給下個對話去做", or similar phrases in any language.
---

# Conversation Handoff

> **Version: v3** — merged the former separate language skills into a single skill with output language following user preference.

When the user triggers a handoff, execute the steps below in order. The goal is to let the next Claude session reconstruct the full working context from the handoff document alone — minimal back-and-forth with the user.

**Output language**: write the handoff document and handoff message in the language saved by first-run setup (Step 0.7: the `language` option, shown by `setup.py show`). If none is saved, use the language the user works in (their `CLAUDE.md` or `AGENTS.md`, else the conversation's language). This skill's own text is English because it instructs you, not the user. Field labels in existing files may use English or Traditional Chinese — keep whatever the target file already uses rather than switching it; a new pending file uses the label set `setup.py show` reports as `labels`.

**Tools path**: commands below use `${CLAUDE_PLUGIN_ROOT}/tools/`. If that variable is empty or appears unsubstituted (Codex, Antigravity and other agents that read this file directly), the tools are in `../../tools/` relative to this `SKILL.md`; use that absolute path instead.

**Running the tools**: always through `sh "${CLAUDE_PLUGIN_ROOT}/tools/py" <tool>.py ...`, never `python3` directly. The launcher picks the first Python 3 that really runs (`python3`, `python`, `py -3`); on Windows `python3` is often a Microsoft Store stub. If it exits 127, no Python 3 was found: tell the user what it printed, finish the handoff document and message anyway, and say the pending index was not updated.

## Configuration

This skill reads user configuration (workspace root, handoff directory, optional template path, etc.) from the user's `CLAUDE.md`. See [`references/user-config.md`](references/user-config.md) for the required and optional variables and how users declare them.

If the user has not configured anything, defaults apply: workspace root is inferred from the conversation, handoff documents go to `<WORKSPACE_ROOT>/_handoffs/`, no template is used.

## Step 0: Get the current time

Before writing anything, get the precise current time:

```bash
date '+%Y-%m-%d %H:%M:%S %Z'
```

Use this timestamp for the filename and all time references in the document. Never estimate or guess.

## Step 0.5: When the AI suggests a handoff (vs user-triggered)

If the user explicitly triggered the handoff, skip this step and go to Step 0.7.

The underlying question for proactive suggestion is: **would continuing in this session cost the next session more than starting fresh?** The next session will need to reconstruct the working context — if that reconstruction cost is already approaching the cost of just writing it down explicitly, it is time to suggest a handoff.

The table below lists common signals as reference anchors. Treat them as heuristics, not rules. Combine multiple weak signals when judging; do not trigger on a single signal that contradicts the underlying question.

| Signal | Reference anchor | Why this signal | Action |
|--------|------------------|-----------------|--------|
| Topic shift | New topic unrelated to current work | A different topic means almost no shared context survives — better to start fresh | Suggest opening a new conversation (not a handoff) |
| Turn count + density | Around 15–20 turns combined with high information density | High-density turns accumulate state the next session must reconstruct; the cost grows superlinearly with turn count | Suggest a handoff |
| Turn count + task incomplete | Around 20+ turns with the task still in progress | At this length, the gap between "what was decided" and "what is in the conversation transcript" is wide enough that an explicit summary saves the next session significant time | Strongly recommend a handoff |
| Deliverable complete | A stage output is ready (file written, decision made, milestone reached) | Stage boundaries are natural compression points — handing off here lets the next session start from a clean state rather than mid-flight | Natural handoff point |
| Task complete + context shift | Next work is different in nature (e.g. design → execution) | Different work types need different mental models; carrying the previous session's framing is friction, not help | Suggest `/clear` or a new conversation |
| Context growth rate | Each turn produces large output that keeps growing | If output volume per turn is increasing, the session is accumulating state faster than it is consolidating — a handoff before the curve gets steeper is cheaper than after | Prepare for handoff proactively |

What "high information density" looks like in practice: multiple file edits, dense decision-making, accumulated context the next session would need to reconstruct, or several rounds of tool-result interpretation. Low density: short Q&A, quick lookups, single-file simple edits.

**Make the exit condition explicit.** When suggesting a handoff, confirm with the user where the current session should stop ("what counts as done for this handoff?"). When the user triggers the handoff manually, infer the exit condition from context and write it into the frontmatter without asking.

**Don't use "context is full" as the signal.** With long context windows, raw token count is no longer a reliable cue. Use turn count, information density, and topic coherence instead.

## Step 0.7: First-run setup check

Only run this step **after the handoff is confirmed to proceed** — user-triggered, or AI-suggested and user agreed. If Step 0.5 ended with the user choosing `/clear` or a new conversation instead, skip this step.

Run `sh "${CLAUDE_PLUGIN_ROOT}/tools/py" setup.py show`. It prints JSON with `configured`, the saved `language`, the pending label set, and the watcher's state.

- **`configured` is true** → proceed to Step 1. Never ask the setup questions again.
- **`configured` is false** (first run) → do not stop to ask. Save the defaults now with `setup.py apply --language <this conversation's language> --watcher on`, run the whole handoff with them, and end your reply with the three setup questions, each showing the default already saved, so the user can change any of them by replying. Details and wording: [`references/first-run-setup.md`](references/first-run-setup.md). A first-run question must never delay the handoff, because the handoff may be running unattended (non-interactive, or sent by handoff-watcher).
- **`setup.py apply` exits 3** (not a Claude Code install, e.g. Codex or Antigravity) → skip saving; follow the language rule above.

At first run only, also mention session identifiers in passing — see [`references/session-identifier.md`](references/session-identifier.md). It never blocks the handoff.

## Step 1: Detect environment and save location

Do NOT ask the user what environment they are in. Detect it by checking which tools are available:

| Environment | Detection | Save strategy |
|-------------|-----------|---------------|
| Desktop app with MCP | Filesystem tools or `osascript` available | Write directly via MCP or osascript |
| Web / mobile app (with compute) | No Filesystem tools, but bash / create_file available | Create a downloadable `.md` in the output area |
| Web / mobile app (no compute) | Neither Filesystem nor bash available | Output full content in a code block for copy-paste |
| CLI / terminal agent | Local filesystem access | Write directly to the filesystem |

**Save location**: under `HANDOFF_DIR` as declared in user config (default: `<WORKSPACE_ROOT>/_handoffs/`). If the directory does not exist, create it.

For environments without filesystem access, tell the user:
1. The suggested filename: `Handoff_{YYYY-MM-DD}_{short-topic}.md`
2. Where to save it: `<HANDOFF_DIR>` on their machine

## Step 2: Determine handoff type

Scan the conversation and pick one:

- **Type A — conversational handoff (default).** Planning, design, writing, file organization, research discussion, etc.
- **Type B — code task handoff.** The conversation produced an actionable task for another agent to execute (code change, script, batch operation). Type B needs explicit objectives, current state, and verifiable acceptance criteria. See [`references/type-b-structure.md`](references/type-b-structure.md).

## Step 2.5: Determine audience

Handoff is **active compression** — rewriting the current conversation into the minimum form the *next reader* needs. The reader's identity matters.

| Audience | When | Writing style |
|----------|------|---------------|
| `model` (default) | Next session is another Claude / LLM picking up the work | Dense, structured, token-efficient; skip motivational prose; use short tags and bullets; causal chains via `→` are fine |
| `human` | User explicitly says the handoff is for a person to read (themselves, a colleague, a collaborator) | Full sentences, narrative flow, explicit rationale, avoid shorthand and model-oriented jargon |

**Detection**: default to `model`. Switch to `human` when the user's trigger message says so — e.g. "this is for me to read later", "handoff for <person-name>", "I want to print this", "write it so a person can understand". If unsure, ask once.

Write the chosen audience into the frontmatter (`audience: model` or `audience: human`) so any future reader knows which writing style is in effect.

## Step 3: Resolve all paths

Every path written to the handoff document must start with `~/` or be an unambiguous absolute path. This is the single most important correctness constraint of the skill. See [`references/path-resolution.md`](references/path-resolution.md).

## Step 4: Create the handoff document

### 4a — With template and Filesystem access

If the user has `TEMPLATE_PATH` configured AND Filesystem MCP is available, use the template-based flow for speed and accuracy. See [`references/template-workflow.md`](references/template-workflow.md).

### 4b — Without template

Generate the document inline using the structure below.

### 4c — Core document structure

Every handoff document has these core sections:

```markdown
---
date: YYYY-MM-DD
topic: Project name
workspace: ~/full/path/to/workspace/
exit_condition: [complete / interrupted / branched] — one-line description
type: handoff
audience: model           # "model" (default) or "human" — see "Audience" section below
prev: ~/...previous-handoff-path (omit line if none)
---

> **Document location:** ~/full/path/to/HANDOFF_DIR/Handoff_YYYY-MM-DD_slug.md

# [Project name] — Handoff YYYY-MM-DD

## Workspace root
`~/full/path/to/workspace/`

## Completed in this session
(Each item: "problem / context → finding / conclusion → action taken")
(Causal chain, not just a list — so the next session understands why, not only what)
(All paths in full `~/...` form)

## Pending / to-do
(Grouped by deadline or time frame, e.g. "### Before 3/14")
(Each item: why this deadline — so the next session can judge urgency)
(Flag dependencies: which items must precede others)
(For open-ended tasks with no hard deadline, state the relative priority instead)
(**Attach one line per item: what "done" looks like** — which file will exist, containing what. See "Deliverable clause")

## Key decisions and rationale
(Record judgments made and why)
(Include "alternatives considered but rejected" — prevents the next session from re-exploring dead ends)

## File changes
- Created: `~/...`
- Modified: `~/...`
- Deleted: `~/...`
```

### 4d — Optional sections

Append optional sections based on context. See [`references/optional-sections.md`](references/optional-sections.md) for the decision rules and templates. Typical additions include a key-files quick reference, cross-workspace links, a schedule, or verification anchors.

### 4e — Type B additional sections

For Type B handoffs, insert task-specific sections (objectives, current code, acceptance criteria, out-of-scope) between the core structure and optional sections. See [`references/type-b-structure.md`](references/type-b-structure.md).

### 4f — Action tracker sync (opt-in)

If the user has `ACTION_TRACKER` configured, sync the handoff's completed and pending items to the tracker file. See [`references/action-tracker-sync.md`](references/action-tracker-sync.md). Skip this step if `ACTION_TRACKER` is not set.

## Writing principles

The primary reader of a handoff document is the next Claude session. Design for minimum-token reconstruction of working context.

- **Make the causal chain explicit.** Record not just "what was done" but "why this way" and "what was considered but rejected." The biggest time-waster for the receiving session is re-walking dead ends.
- **All paths self-contained.** Every path in `~/...` form. The receiving session has zero context about directory structure; any path that requires guessing is a waste.
- **Make time pressure and dependencies explicit.** Group pending items by deadline with a reason attached, so the next session can judge priority without relying on vague "high / medium / low" labels.
- **Use the actual timestamp from Step 0.** Never estimate.
- **Deliverable clause.** Attach to each pending item one line saying what "done" looks like — which file will exist, containing what. E.g. "when done, `docs/notes.md` exists and contains an 'acceptance criteria' section." Stating what "done" looks like provides an observable standard so any future session can mechanically verify whether the item was completed without relying on proxy signals.
- **Before marking any existing todo as "done", pass the completion gate below.** This skill's deliverable clause governs *writing* (an acceptance standard for the future reader). Marking an existing todo as complete is *judging* — a different act with a stricter bar.

### The completion gate (built in — do not rely on the user's CLAUDE.md for this)

This gate is part of the skill because a handoff that misreports finished work is worse than no handoff: the next session skips real work on your word. If the user's own `CLAUDE.md` also defines a completion gate, theirs wins where stricter.

**Hard rule**: before recording anything as "done / landed / shipped / archivable", run `ls` or `grep` to confirm the artifact exists, **and paste the command and its output into the handoff**. A completion claim with no command output is not a judgment — it is a guess, and must not be written down as fact.

**Three signals that are never evidence of completion:**

| Signal | Why it fails |
|---|---|
| Chronology | "A later handoff exists in this workspace" proves only that the workspace is still alive |
| Self-declaration | A documentation page saying "landed", a README version bump, a prior handoff's "complete" — all written *at the time of the claim*, not verified after the fact |
| Name clues | Filename, directory name, file size, mtime are clues *about* content, not the content itself |

**Existence is not completion.** After locating the artifact, confirm it carries no pending markers: "TODO", "FIXME", "DRAFT", "PENDING", "UNCONFIRMED", "待確認", "待審", "尚未查證", or "⬜". Paste the command and its output into the artifact so that a missing evidence column is immediately visible rather than masked by self-declaration.

## Step 5: Generate and present the handoff message

After writing the handoff document, output the handoff message as a standalone paragraph in the chat. The user copy-pastes this message to start the next session — they should not have to open the handoff file to find it.

### Output rules

**You MUST precede the handoff message with a one-line lead-in that says explicitly what it is and what to do with it.** Put the lead-in on its own line, then a blank line, then the handoff message itself.

The lead-in must convey three things: **this is the handoff message**, **copy it**, **paste it into a new conversation**. Wording may vary; the three information points may not. Examples:

- "Here's the handoff message — copy it and paste it into a new conversation to continue:"
- "Handoff message below. Copy and paste it into your next session:"

The lead-in ensures first-time users immediately recognize the handoff message and know to copy and paste it into a new session.

Output the handoff message **body** as plain text — no blockquote prefix (`>`), no code-block fence (triple backticks) — separated from surrounding text with blank lines above and below. This ensures the user's clipboard captures only the message content without prefix characters polluting the pasted message.

In the pending file the message is fenced (Step 5.5) because if your editor supports a copy button on code blocks, it yields clean plain text without manual selection: **unfenced in the chat, fenced in the file.**

**Trailing boundary — you MUST close the message with an explicit end marker.** Put a blank line after the message body, then a short line on its own in the user's language saying the handoff message ends there — e.g. `— end of handoff message —`. An explicit end marker tells the user exactly where the handoff message ends so nothing needed is truncated when copying. The end marker is required either way, even when the message is not the last block.

Then, if anything follows, separate it with another blank line.

### Handoff message templates

(The code blocks below are for template demonstration only. When outputting the actual handoff message to the chat, remove the code block wrapper and deliver as plain-text paragraph.)

**The message body ends at the `Suggested model` line** (or at `Exit condition` when that field is omitted). Everything through that line is part of what the user copies; the end marker goes on the next line, outside the body.

**Desktop / local (handoff file already on the user's machine):**

```
I am continuing work on [project name]. Please read the handoff document below first — it contains the background, completed items, and pending tasks:

[full ~/... path to the handoff document]

Workspace root: [~/... full path]

Current state: [one-line summary of status and next step]
Exit condition: [complete / interrupted / branched — exit condition]
Suggested model: [optional, see "Suggested model field" below]
```

**Web / mobile (handoff file needs manual upload):**

```
I am continuing work on [project name]. I have a handoff document to share.

Please read the attached file (Handoff_YYYY-MM-DD_slug.md) first — it contains the background, completed items, and pending tasks.

Workspace root: [~/... full path]

Current state: [one-line summary of status and next step]
Exit condition: [complete / interrupted / branched — exit condition]
Suggested model: [optional, see "Suggested model field" below]
```

**Type B (code task handoff):**

```
[One-sentence task description]. Please read the task handoff document below — it contains the objective, current logic, and acceptance criteria:

[full ~/... path to the handoff document]

Workspace root: [~/... full path]

Key changes: [list the main change points so the receiving agent knows the scope]
Exit condition: [complete / interrupted / branched — exit condition]
Suggested model: [optional, see "Suggested model field" below]
```

### Suggested model field (optional)

Purpose: when the handoff is consumed, the next session sees the model routing recommendation without having to consult CLAUDE.md routing rules.

Fill rule (pick one; **omit the line entirely if none applies**):

- **Single-stage task**: list the model directly, e.g. `Opus (proposal writing)` or `Sonnet (document conversion)`
- **Multi-stage with different models per stage**: list per stage, e.g.
  ```
  Suggested model:
    - Stage 1 (document digestion): Sonnet
    - Stage 2 (folder restructure): Opus
    - Stage 3 (main draft): Opus
  ```
- **Task aligns with workspace CLAUDE.md routing**: write "per project rules", e.g. `per ~/path/to/workspace/CLAUDE.md model selection`
- **No useful routing recommendation**: omit the line, do not write a placeholder like "no recommendation"

Decision basis: the user's global CLAUDE.md "model selection" section, the workspace CLAUDE.md "model selection" section, and any routing skill the user has configured.

### Principles for the message

- First line names the project
- Both the handoff path and the workspace root use full `~/...` form
- If the file is not on the user's machine, remind them to upload or save it first
- One sentence summarizes current state and suggested next step
- If there is an `INDEX.md` or other navigation file, mention its full path
- Keep the whole message under ~8 lines by default; if the multi-stage **Suggested model** block is needed, allow up to ~12 lines
- The **Suggested model** field is included only when it provides useful routing; omit the line entirely if not (do not write a placeholder)

## Step 5.5: Append the handoff message to the central file (required, never skip)

After printing the handoff message to the conversation, append it — **in the same turn** — to the central handoff-message file. The user should never have to paste it manually.

**Target file**: the value of `PENDING_FILE` from the user's config (see [`references/user-config.md`](references/user-config.md)). Default when undeclared: `<WORKSPACE_ROOT>/_handoffs/pending.md`.

> This path is deliberately **not** workspace-relative at read time — it is one central queue shared by every workspace, so a user working across several projects still has a single place to look. Resolve it once from config; never hard-code a machine-specific absolute home path on any OS (`/Users/<name>/`, `/home/<name>/`, `C:\Users\<name>\`) — write `~`-relative paths instead so the same files work across several machines.
> If the file does not exist (first run, new machine, or never set up), run `mkdir -p "$(dirname "$PENDING_FILE")"/archive`, create the skeleton via [`references/pending-file-setup.md`](references/pending-file-setup.md), then append.
>
> **Create it without asking.** The pending file is part of the handoff the user asked for, not a separate change that needs approval, and a handoff that is not queued is lost to the next session. After appending, name the file's location in one line so the user knows where the queue lives.

**Entry format** (append at end of file):

If `<PENDING_DIR>/_format.md` exists, **read it and follow it** — it is the authoritative entry format for that user's file, and it may have been revised since this skill was written. The template below is the fallback when no `_format.md` is present.

````markdown
## <project name — no date prefix>

| | |
|---|---|
| Created | YYYY-MM-DD HH:MM |
| Status | Ready |
| Workspace | `~/...` |
| Handoff document | `~/.../Handoff_YYYY-MM-DD_slug.md` |
| Exit state | complete / interrupted / branched — <exit_condition> |
| Done when | <observable deliverable — see Step 4> |
| Next | AI / User / External — <one line: who moves first> |

### Handoff message

```
<full handoff message, plain text, verbatim identical to what Step 5 printed>
```

---
````

A built-in zh-TW label set is also supported. The index follows whichever label set the file uses (detected by whether `### 交接語` is present):

| Field | en | zh-TW |
|---|---|---|
| message_heading | `### Handoff message` | `### 交接語` |
| created | Created | 建立 |
| status | Status | 狀態 |
| workspace | Workspace | 工作區 |
| prereq | Prerequisite | 前置 |
| deadline | Deadline | 期限 |
| doc | Handoff document | 交接文件 |
| exit | Exit state | 結束狀態 |
| exit_reason | Exit reason: | 離開原因： |
| done | Done when | 完成長什麼樣 |
| next | Next | 下一步 |
| link | Linked | 連動 |
| waiting_on | waiting on: | 等： |
| registered marker | `→ queued` | `→ 提列` |

Next-mover values (first word of the Next field):

| Value | en | zh-TW |
|---|---|---|
| ai | AI | AI |
| user | User | 老師 |
| external | External | 外部 |
| unset (index only) | unset | 未填 |

**Two format rules:**

1. **The title carries no date prefix.** The timestamp goes in the `Created` row to keep entry titles clean for link matching.
2. **The handoff message is wrapped in a bare code fence** (no language tag) in the file for easy one-click copying in markdown viewers, while omitting language tags prevents syntax highlighters from recoloring file paths.

**Field semantics** — when `_format.md` exists it is authoritative and the following is only a summary of it. Do not restate its field rules here; edit `_format.md` instead, so there is one place to change. The essentials, for the no-`_format.md` case:

- Use the real timestamp from Step 0 for `Created`; never estimate.
- **Status is not always "Ready".** Distinguish *ready now* from *blocked*, and when blocked add a `Prerequisite` row naming the blocker.
- **Next says who has to move first — exactly one of `AI`, `User`, `External`, as the first word.** `AI` = the next session can start without asking the user anything; `User` = the user must decide, answer, or act by hand first; `External` = waiting on something outside both (a date, another session, a third party). The index groups by this value, listing `AI` first so the user can see what starts without them; the fixed Next vocabulary lets automated scripts count stale values later. Anything else is indexed as `unset`.
- **When `Prerequisite` names another pending entry, write it as `[[#<that entry's exact title>]]`.** The index counts "finishing A unlocks N" by matching that link.
- **A deadline gets its own row and carries a concrete date only — never a countdown, never an alarm symbol.** A hard-coded date never rots, whereas a hard-coded countdown computed at write time is wrong tomorrow. Symbols turn a resident reference document into an alarm that interrupts the user (if the user's `CLAUDE.md` defines a cognitive-load discipline, follow theirs).
- **Never record line counts or file sizes in entries.** Paths are stable identifiers, whereas line counts go stale.

**Write rules:**

- The message must be **verbatim identical** to what Step 5 printed — copying from the file and copying from the conversation must yield the same text.
- **Append, never overwrite.** The pending file is an accumulating file and must never be rewritten wholesale.
- If one handoff produces several documents (interleaved projects), append **one entry per document**.
- **After appending, verify the write and report the verification — not the intent.** Run a `grep` for the new entry's title in the pending file and paste the result. Only then state that it was written. Do not dump the file contents.

  ```bash
  LC_ALL=C grep -c "^## <the exact title you just appended>" "$PENDING_FILE"
  ```

  Expected output is `1`. If it is `0`, the append silently failed — say so explicitly and tell the user to save the message manually. If it is `2` or more, you appended a duplicate — stop and resolve it before continuing. Running `grep` confirms the write actually succeeded on disk rather than relying on self-declaration.

  Do not print the confirmation because it is required; print it because you ran the check and it passed. If you did not run the check, do not claim the entry is registered. Stating registration without verification is self-declaration, which provides no reliable evidence that the append succeeded.

- **In the final status summary of your reply, include the queue registration as a verified item**, alongside the other completion evidence — e.g. `Handoff message queued to pending.md (grep count 1) | index <N> entries (--audit passed)`. The user reads that summary to decide whether the handoff is finished; a handoff whose message never reached the queue is not finished, and that must be visible there rather than only in the tool output above.
- If the write fails (missing path that cannot be created, permission error), **say so explicitly** and tell the user to save the message manually — never fail silently.

### Retirement check (after appending, same turn)

**Only check existing entries for the same workspace.** Do not scan the whole file or do a general tidy-up.

1. After appending, `grep` the pending file for other entries whose `Workspace` matches this one.
2. For each, ask one question: **does this handoff supersede it?** (later progress on the same work line → yes; same workspace but a different task → no).
3. For those superseded, cut the whole entry to `<PENDING_DIR>/archive/YYYY-MM.md` (same directory as `PENDING_FILE`; create the month file if absent) and prefix it with `## Exit reason: superseded — <one line>`.
4. If unsure, **leave it alone** and ask the user in one line: "The pending file still has an entry <title> — does this handoff supersede it?"

**Retire only what this handoff supersedes.** Other stale entries (things the user finished themselves, external events that vanished) are out of scope — that remains a dedicated session's job. Checking for superseded entries during handoff ensures obsolete entries for the same workspace are promptly archived rather than accumulating indefinitely.

**Still do not**:

- Deduplicate or re-sort the pending file as a whole.
- Delete any entry (retiring means **cutting to** `archive/`, not deleting).
- Judge staleness of entries this handoff does not supersede.
- Mirror the message anywhere else.

## Step 5.6: Rebuild the pending-file index (mandatory, immediately after Step 5.5)

Once the append and the retirement check are both done, rebuild the index **in the same turn**:

```bash
sh "${CLAUDE_PLUGIN_ROOT}/tools/py" pending_index.py --path "<PENDING_FILE>"
```

Replace `<PENDING_FILE>` with the absolute path you wrote to in Step 5.5. Always pass `--path`: without it the tool falls back to the `PENDING_FILE` environment variable or the current folder, which can rebuild a different pending file.

The tool scans every entry in the pending file and rewrites a clickable index between the `<!-- INDEX:BEGIN` (the tool matches this prefix only) and `<!-- INDEX:END -->` markers at the top of the file (if your editor supports wikilinks, clicking a title jumps straight to that entry), in four parts: deadlines sorted by date (past ones marked overdue; zh `已過`), entries grouped by `Next` mover with the topic as a trailing tag, blocked entries with what they wait on (`waiting on: ...`; zh `等：...`), and two collapsed timelines (by date registered, by date of the work). Entries past their deadline, or with no deadline and no activity for 60+ days (long-idle; zh `久放`), are counted as retirement candidates (zh `待確認去留`) — a placement, not an alert; the user decides when to review. Because those labels depend on today's date, `--check` may report the index stale the next day; re-running the tool refreshes the labels.

**Rules**:

- **Order matters** — run it only after both the append and the retirement cut, or the index will miss the new entry or retain a retired one.
- The tool is **idempotent**: re-running replaces only the index block, never appends or touches anything else. Safe to re-run at any point.
- The index block is tool-maintained. **Neither humans nor AI may hand-edit it** — manual changes are overwritten on the next run.
- Paste the tool's output line (e.g. `Index updated: ... (<N> entries)`) into your reply as completion evidence (per the completion gate in Step 4).
- **Then run `--audit` and paste that output too.** `--check` only confirms the index matches a freshly computed one — the tool compared against itself, which cannot reveal that the generator is wrong. `--audit` asserts the output is *correct*: every entry indexed, none duplicated within a section, no back-link inside a handoff message's fence. Its entry count figure is also the second half of the Step 5.5 proof — it says the new entry is not merely present in the file but actually reached the index the user navigates by.

  ```bash
  sh "${CLAUDE_PLUGIN_ROOT}/tools/py" pending_index.py --path "<PENDING_FILE>" --audit
  ```
- **Reconcile the entry count against what you actually did — not against "+1".** Step 5.5 can both append and retire in the same turn, so compute the expected count as `before + appended − retired`. Appending one while retiring one nets **zero change**, and that is correct behavior, not a fault. A naive "+1" expectation flags that healthy case as a failure, and worse, masks real faults. Only stop and investigate when the count disagrees with that arithmetic.
  - The tool identifies an entry by its message heading block (the parser accepts both `### Handoff message` and `### 交接語` in any file), so a section with no message heading block is skipped. If the count is short, look for a missing or misspelled heading first.
- If the tool is missing or fails, **say so explicitly** and warn that the index is stale — never fail silently. Using a dedicated tool guarantees deterministic, verifiable index generation and prevents errors that occur when manually formatting large indexes.

## Notes

- If the conversation covered multiple projects, write a separate handoff document for each.
- If a handoff for the same topic and date already exists, update it rather than creating a new one.
- **Already-decided next steps are executed directly.** If the handoff or user instruction specifies the next step, the AI proceeds to that step after finishing the current one, without inserting a confirmation question.
- **Time-sensitive operations.** When the work involves schedules, reminders, deadlines, or "what's good to do now," always run `date` first to get precise current time — never estimate.
- **Self-contained principle.** The handoff document should let the next session resume work without needing the chat history. Objectives, completed items, output paths, next-step commands, and the handoff message itself — all present, all explicit.
