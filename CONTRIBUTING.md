# Contributing

Issues and pull requests are welcome.

- Keep the skills tool-agnostic: no machine-specific paths, names, or services in examples.
- Run the checks before opening a pull request:

  ```bash
  python3 -m unittest discover -s plugins/handoff/tools/tests
  claude plugin validate . && claude plugin validate plugins/handoff
  (cd plugins/handoff-watcher && claude plugin test . && claude plugin validate .)   # if the watcher lives in this repo
  ```
- Behavior changes to `pending_index.py` need a test in `plugins/handoff/tools/tests/`.
- Write commit messages in English, one change per commit.
