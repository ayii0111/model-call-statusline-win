# model-call-statusline-win

[model-call-statusline](https://github.com/ayii0111/model-call-statusline) 的 Windows 版：在 Claude Code 的狀態列顯示**最近一次提問**實際調用了哪些能力，以及正在跑的工具。

```
⏵⏵ model-call  🔧 Bash×3 Read×2 │ 🎯 zsh-rule │ 🔌 claude_ai_Notion×2 │ 🤖 Explore │ 🪝 PreToolUse×3
 ✔ Read  model-call.sh  ·  思考 8s + 執行 1s
 ● zsh-rule ▸ Bash  檢查專案 git 狀態  ·  12s
```

內容、設定檔（`~/.claude/statusline-model-call/config.sh`）、`/calls`、`/fold`、`/model-call-expand` 的用法都與 macOS 版相同，見原 repo 的說明。

## 安裝／移除（Windows）

需求：Windows 10 x64 以上、[Claude Code](https://docs.claude.com/en/docs/claude-code)、Git for Windows（Claude Code 本來就需要）。

一鍵安裝：

```powershell
irm https://raw.githubusercontent.com/ayii0111/model-call-statusline-win/main/install.ps1 | iex
```

或先下載、檢視內容後再執行：

```powershell
irm https://raw.githubusercontent.com/ayii0111/model-call-statusline-win/main/install.ps1 -OutFile install.ps1
# 使用者自行檢視內容
.\install.ps1
```

移除：

```powershell
irm https://raw.githubusercontent.com/ayii0111/model-call-statusline-win/main/uninstall.ps1 | iex
```

請一律用這兩個腳本，只用 `claude plugin install／uninstall` 會裝不完整。重新執行安裝指令即可更新。不要和 macOS 版（`model-call@plugins-hybrid`、`stream-tap@plugins-hybrid`）同時安裝。

## 安裝做了什麼

| 步驟 | 內容 |
|---|---|
| mod `model-call`、`stream-tap` | 從本 repo 的 marketplace（`model-call-statusline-win`）安裝，在 Claude Code 內聽事件，把狀態列內容寫到 `~/.claude/statusline-model-call/view/` |
| jq | Git for Windows 沒有 jq，從 [jqlang/jq](https://github.com/jqlang/jq) 下載 `jq.exe`（驗證 SHA256）到 `~/.claude/statusline-model-call/bin/`，只在安裝／移除時用 |
| `scripts/setup.sh`（Git Bash） | 放置 `model-call-view.sh`、`fold.sh` 等腳本；`config.sh` 不存在才放入；接上 `statusLine`；註冊 `/model-call-expand` 與它的 hook。原 `settings.json` 備份為 `settings.json.bak-statusline-model-call` |

`config.sh` 預設帶著 macOS 上的個人設定：排除 Orca 與 `separator.sh` 的 hook、展開時顯示 10 筆紀錄。

## 與 buty-statusline-win 一起用

兩者可以同時安裝，安裝順序不限，會共用統一入口 `~/.claude/statusline-wrapper.sh`：coralline 在第一列，model-call 在下面。

| 情況 | 處理 |
|---|---|
| `refreshInterval` | model-call 只在原本沒有設定時設成 1；buty 裝了就是 0（事件驅動，省電）。buty 移除時，若 model-call 還在，會改回 1 |
| 統一入口裡沒有標記的列 | 先裝 model-call 再裝 buty 時，buty 會把 model-call 原本的指令包進入口檔（沒有標記）。model-call 重裝或移除時會一併認出並清掉，不會重複，也不會留下指向已刪除腳本的列 |
| 同時寫 `settings.json` | buty 的 `refresh-all.sh` 在背景改 `refreshInterval` 時，兩邊的安裝／移除都會先等它結束 |

和 buty 一起用時，`refreshInterval` 是 0：model-call 的讀秒與閃爍只在 Claude Code 有事件（串流、工具開始與結束）時更新，不會每秒跳動。這是為了省電而刻意的取捨，與 macOS 上兩者並用時相同。

## 與 macOS 版的差異

- 安裝／移除改成 PowerShell 腳本，`settings.json` 與統一入口的處理在 Git Bash 執行（`scripts/setup.sh`）
- 兩個 mod：家目錄在 `HOME` 不存在時改用 `USERPROFILE`；檔名同時以 `\` 與 `/` 切分
- 狀態列與 hook 指令的路徑寫成 `bash "C:/Users/..."`，不依賴檔案的執行權限
- `model-call-view.sh` 讀 stdin 加上 5 秒逾時（Git Bash 的管線偶爾收不到 EOF）；拿掉舊版 mod 用的 jq 過渡腳本
- `model-call-expand-hook.sh` 以 bash 組 JSON，執行時不需要 jq
- `.gitattributes` 固定 `.sh` 等檔案為 LF，避免 Git for Windows 轉成 CRLF 讓 bash 出錯

MIT
