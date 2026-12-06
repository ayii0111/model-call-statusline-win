#!/usr/bin/env bash
# model-call fold —— 控制 statusLine 歷史區的展開／收合
#
# 用法：
#   fold.sh            暫時切換（展開 ⇄ 收合），只在當下這一輪有效
#   fold.sh expand     持續展開模式
#   fold.sh collapse   持續收合模式
#   fold.sh auto       自動模式（在跑=展開、收工=收合）＝預設
#
# 一般透過 slash command 呼叫，不必自己跑：
#   /model-call-expand            暫時切換
#   /model-call-expand expand     持續展開
#   /model-call-expand collapse   持續收合
#   /model-call-expand auto       回到自動
#
# 「暫時」與「持續」是不同的需求，所以分開：
#   暫時 = 我現在想多看兩眼 —— 下一則指示送出就自動失效，回到自動
#   持續 = 我就是要它一直這樣 —— 不會被還原，直到改回 auto
#
# 實作上靠檔案內容的 temp: 前綴區分，失效判斷由 model-call.sh 比對
# 本檔 mtime 與本輪 user prompt 的時間來做。

set -u

CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
FOLD_FILE="$CLAUDE_DIR/statusline-model-call/fold"

mkdir -p "$(dirname "$FOLD_FILE")" 2>/dev/null || true

current=""
[ -f "$FOLD_FILE" ] && current=$(head -n1 "$FOLD_FILE" 2>/dev/null | tr -d '[:space:]')

case "${1:-toggle}" in
  expand|expanded)     next="expanded"  ; label="持續展開" ;;
  collapse|collapsed)  next="collapsed" ; label="持續收合" ;;
  auto|clear|reset)
    rm -f "$FOLD_FILE"
    echo "model-call: 自動（在跑=展開、收工=收合）"
    exit 0
    ;;
  toggle)
    # 只看「展開與否」，持續或暫時都算 —— 從使用者的角度，
    # 看到的是展開就該切成收合，不該因為底下是哪一種而行為不同。
    case "$current" in
      expanded|temp:expanded) next="temp:collapsed" ; label="暫時收合" ;;
      # 沒有覆寫時，把第一次切換視為展開 —— 會想按它的時機幾乎都是
      # agent 收工後想回頭看，那時預設正好是收合的。
      *)                      next="temp:expanded"  ; label="暫時展開" ;;
    esac
    ;;
  *)
    echo "用法: $(basename "$0") [toggle|expand|collapse|auto]" >&2
    exit 2
    ;;
esac

printf '%s\n' "$next" > "$FOLD_FILE"
echo "model-call: $label"
