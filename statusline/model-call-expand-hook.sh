#!/usr/bin/env bash
# UserPromptExpansion hook for /model-call-expand
#
# 目的是讓 /model-call-expand 純粹在本機生效，完全不驚動模型。
#
# CC 處理 slash command 的順序是：認出指令 → 觸發 UserPromptExpansion →
# 若 hook 回傳 decision:"block" 就終止，commands 檔案的內容從未送出。
# 所以這支腳本在「展開階段」把事情做完再 block，整個流程不會產生任何一次模型呼叫。
#
# 搭配 commands/model-call-expand.md 的 disable-model-invocation: true。
#
# Windows 版：用 bash 呼叫 fold.sh（不依賴執行權限），JSON 以 bash 組，不需要 jq。

set -u

cat >/dev/null 2>&1   # 吃掉 stdin 的 hook payload，不讀也要收

CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
FOLD_SH="$CLAUDE_DIR/statusline-model-call/fold.sh"

if [ -f "$FOLD_SH" ]; then
  # 後面的參數（/model-call-expand collapse 這種）原樣轉給 fold.sh；沒給就是 toggle。
  out=$(bash "$FOLD_SH" ${CLAUDE_USER_PROMPT_ARGS:-} 2>&1) || out="切換失敗"
else
  out="找不到 $FOLD_SH"
fi

# reason 會顯示給使用者看：跳脫反斜線、引號與控制字元
out=${out//\\/\\\\}
out=${out//\"/\\\"}
out=${out//$'\r'/}
out=${out//$'\n'/\\n}
out=${out//$'\t'/\\t}
printf '{"decision":"block","reason":"%s"}\n' "$out"
