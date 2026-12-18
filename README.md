# Handoff：Claude Code 交接外掛

English: [README.en.md](README.en.md)

對話做到一半要換新對話時，這個外掛會把目前的工作整理成一份交接文件。下一個對話讀了就能接著做，不用重新說明背景。

repo 裡有兩個外掛：

- **handoff**：寫交接文件、印出一段可以直接貼到新對話的交接語，並把待接手的工作記在一份清單（pending.md），清單最上面有自動產生的索引。
- **handoff-watcher**：對話閒置大約 50 分鐘（提示快取一小時後過期）、context 用量超過門檻，或用量額度快用完時，它會自動在對話裡送出「請交接」，讓交接在快取過期前做完。

## 安裝

需要先裝好 Claude Code 和 Git。在 Claude Code 裡輸入：

```
/plugin marketplace add YRC-Lab/handoff-plugin
/plugin install handoff@handoff-plugin
/plugin install handoff-watcher@handoff-plugin
```

裝完後重新啟動 Claude Code。也可以在終端機執行：

```bash
claude plugin marketplace add YRC-Lab/handoff-plugin
claude plugin install handoff@handoff-plugin
claude plugin install handoff-watcher@handoff-plugin
```

handoff-watcher 是選配的。只想手動交接的話，第三行不用執行。

### 確認裝好了

```bash
claude plugin list
```

清單裡應該會看到 `handoff@handoff-plugin`（有裝 watcher 的話，還會有 `handoff-watcher@handoff-plugin`）。在 Claude Code 裡輸入 `/handoff` 時，選單會出現 `handoff:handoff` 和 `handoff:pending-review`。

## 更新

```bash
claude plugin marketplace update handoff-plugin
claude plugin update handoff@handoff-plugin
claude plugin update handoff-watcher@handoff-plugin
```

更新後要重新啟動 Claude Code 才會生效。版本紀錄在 [CHANGELOG.md](CHANGELOG.md)。

## 使用範例

**交接**：工作做到一個段落時，對 Claude 說：

```
交接
```

或輸入 `/handoff:handoff`。Claude 會做這幾件事：

1. 在 `<工作資料夾>/_handoffs/` 寫一份 `Handoff_<日期>_<主題>.md`，內容包括已完成的事、還沒做的事、做過的決定與理由、碰過的檔案。
2. 印出一段交接語。開一個新對話、把它貼進去，新對話就會先讀交接文件再接著做。
3. 把這段交接語加進 `_handoffs/pending.md`，再重新產生最上面的索引。

第一次交接時，會用預設值存好三個設定（交接文件的語言、watcher 要不要開、watcher 的閒置分鐘與 context 門檻），然後照常完成交接，不會停下來等你回答。交接完成後它會列出這三個設定，你可以直接說要改成什麼，例如「交接文件改用繁體中文」。

**整理待接手清單**：說「整理待辦」或「看一下 pending」（或輸入 `/handoff:pending-review`），Claude 會把 pending.md 的條目分組，建議哪些已經完成、可以退場。

## 設定（選填）

不設定也能用：外掛會從對話判斷工作資料夾。想固定位置的話，在專案的 `CLAUDE.md` 加上：

```markdown
## Handoff skill configuration

- WORKSPACE_ROOT: ~/projects/example/
- HANDOFF_DIR: <WORKSPACE_ROOT>/_handoffs/
- PENDING_FILE: <WORKSPACE_ROOT>/_handoffs/pending.md
```

完整的變數說明在 [references/user-config.md](plugins/handoff/skills/handoff/references/user-config.md)。watcher 的門檻（閒置分鐘、context 百分比等）可以用 `claude plugin configure handoff-watcher@handoff-plugin` 查看與修改，說明見 [watcher 的 README](plugins/handoff-watcher/README.md)。

## 會執行哪些東西

- handoff 沒有 hook。它會請 Claude 執行 `sh .../tools/py pending_index.py`（`tools/py` 會依序試 `python3`、`python`、`py -3`，用第一個真的能跑的 Python 3），這支程式只用 Python 標準函式庫，只讀寫你的 pending.md，不連網。第一次設定時會執行 `claude plugin configure`，把設定存進 Claude Code。
- handoff-watcher 是 Claude Code 的 mod（`hooks/register.ts`），不需要 Python；它會在你離開時自動送出交接的訊息。每一次判斷都記錄在 `$CLAUDE_CONFIG_DIR/daemon/handoff-watcher.jsonl`，不記錄對話內容。

## 已知限制

- 需要支援 plugin 的 Claude Code；handoff-watcher 還需要能載入 mod 的版本（`hooks.json` 裡的 `modules`）。在 Claude Code 2.1.352 上測過。
- handoff 需要 Python 3.8 以上（只用標準函式庫）。
- **Windows**：Claude Code 在 Windows 上用 Git Bash 執行指令，所以要先裝 Git for Windows。`python3` 常常只是 Microsoft Store 的空殼（執行時顯示「Python was not found」），python.org 的安裝程式也只提供 `python` 和 `py`；外掛會自動跳過空殼，改用 `python` 或 `py -3`。如果完全沒裝 Python，請從 python.org 安裝，並到「設定 → 應用程式 → 進階應用程式設定 → 應用程式執行別名」關掉 python.exe 與 python3.exe 的別名。Windows 目前只有自動測試，還沒有在實機上完整跑過。
- 待接手清單的索引使用 `[[#標題]]` 連結：在支援 wiki 連結的編輯器（例如 Obsidian）可以點，在其他地方是純文字。
- 在 macOS 上測過；Linux 還沒測。
- handoff-watcher 會在你離開時替你送出交接的訊息。上次說話之後如果已經交接過，它不會再送；每次判斷都記在 `$CLAUDE_CONFIG_DIR/daemon/handoff-watcher.jsonl`，不記錄對話內容。

## 授權

MIT，見 [LICENSE](LICENSE)。
