# First-run setup

The first time the skill runs, it saves default answers to three setup questions in Claude Code's plugin settings, finishes the handoff, and then shows the three questions with those defaults so the user can change them. It never asks again. Everything else (workspace root, handoff folder, pending file) has a default that works without setup; advanced options are in `user-config.md`.

## When this step runs

Only **after the handoff is confirmed to proceed** — the user triggered it, or the AI suggested it in Step 0.5 and the user agreed. If Step 0.5 ends with `/clear` or a new conversation instead, skip setup.

## Detection

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/tools/setup.py" show
```

The output is one JSON object. `configured: true` means a language is saved: skip setup. `configured: false` means this is the first run. `watcher.id: null` means handoff-watcher is not installed.

## First run: save defaults, hand off, then show the questions

1. Save the defaults before the handoff, so the run is complete even if nobody answers:

   ```bash
   python3 "${CLAUDE_PLUGIN_ROOT}/tools/setup.py" apply --language <language of this conversation> --watcher on
   ```

   Exit 3 means the handoff plugin is not in Claude Code's settings (another agent such as Codex or Antigravity): nothing is saved and no questions are shown; the user can note a language in `AGENTS.md`.
2. Run the handoff (Steps 1 to 5.6) with that language.
3. After the handoff message and its end marker, add the three questions in the user's language, each with the value just saved:

   1. **Language** of handoff documents: English, 中文 (Traditional Chinese), or another. Saved: <language>. This also picks the labels of a new pending file: Chinese uses the zh-TW labels, every other language the English ones.
   2. **handoff-watcher**: on or off. It asks for a handoff when the conversation has been idle long enough that the prompt cache is about to expire, or when context use passes a threshold. Saved: on. If `setup.py show` reports `watcher.id: null`, say it is not installed and give the install command `setup.py apply` printed.
   3. **Watcher timing**: idle minutes before the automatic handoff (default 50; keep it under the 60-minute prompt cache) and the context threshold in percent (default 40).

   Close with one line: "Reply to change any of these; otherwise nothing to do."

## When the user answers

Run `apply` again with only what changed, for example `setup.py apply --language zh-TW --watcher on --idle 45 --context 35`, or `--watcher off`. It calls `claude plugin configure` and `claude plugin enable` / `disable`, prints the new state, and is safe to run twice. Watcher changes take effect in the next session; say so in one line. Do not redo the handoff unless the language changed and the user asks for the document in the new language.

## Unattended runs

Nothing changes: a non-interactive run, or a handoff sent by handoff-watcher, follows the same steps. The questions sit at the end of the reply for whenever the user reads it.

## Changing the answers later

`/plugin configure handoff@<marketplace>` (language) and `/plugin configure handoff-watcher@<marketplace>` (every watcher option), or run `setup.py apply` again.

## Cost

One extra command on the first handoff, a short block of questions at the end of that reply, and nothing after.
