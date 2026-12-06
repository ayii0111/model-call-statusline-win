#!/usr/bin/env bash
# model-call-view —— 印出 model-call mod 組好的狀態列
#
# mod 在 CC 程序內聽事件，把每一列預先上色、排好，寫到
#   ~/.claude/statusline-model-call/view/<session_id>.tsv
# 這支腳本只負責讀它、依當下終端寬度截斷主參數後印出。
# mod 沒載入（檔案不存在）時印出 ⏵⏵ model-call -。
#
# statusLine 每秒呼叫一次，所以全程只用 bash 內建功能，不開任何程序
# （舊版每次跑 cat、jq ×2 與管線，約 6 個程序）。
#
# 檔案格式：每列一行，欄位以 \x1f 分隔
#   前段（已上色） 主參數（純文字） 後段（已上色） 固定寬度 主參數寬度 主參數顏色
# 主參數放不下時依顯示寬度截斷並補 …。

# 逐字取出與算碼位需要 UTF-8；在 bash 裡指定 LC_ALL 會立即生效
LC_ALL=en_US.UTF-8

CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
VIEW_DIR="$CLAUDE_DIR/statusline-model-call/view"
# 行尾保留的欄數，避免貼齊右緣時被 Claude Code 的內距擠掉（與舊版相同）。
LINE_MARGIN=4
FALLBACK_COLS=100
ESC=$'\033'

fallback() {
  printf '%s\n' "${ESC}[38;2;204;113;120m⏵⏵ model-call${ESC}[0m  ${ESC}[38;2;124;135;156m-${ESC}[0m"
}

# 讀 stdin 到結尾（read 是內建，不像 $(cat) 要開程序）；用正規表示式取 session_id，不用 jq
# -t 5：Git Bash（MSYS2）上管線的 EOF 偶爾不會到，避免卡住（coralline 同樣這樣做）
IFS= read -t 5 -r -d '' input
re='"session_id"[[:space:]]*:[[:space:]]*"([^"]+)"'
[[ $input =~ $re ]] || { fallback; exit 0; }
VIEW="$VIEW_DIR/${BASH_REMATCH[1]}.tsv"
[[ -f $VIEW ]] || { fallback; exit 0; }

# 終端寬度：Claude Code 會帶 COLUMNS；沒有就用退路值（不呼叫 tput，避免每秒開程序）
COLS="${COLUMNS:-}"
case "$COLS" in ''|*[!0-9]*|0) COLS=$FALLBACK_COLS ;; esac
COLS=$(( COLS - LINE_MARGIN ))

# 顯示寬度：CJK、全形、emoji 佔兩欄，其餘一欄（與 mod 的 cw 相同的區段）
cw() {
  local c=$1
  if (( (c >= 0x1100 && c <= 0x115f) || (c >= 0x231a && c <= 0x231b) || (c >= 0x23e9 && c <= 0x23f3)
     || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
     || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6)
     || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd) )); then
    W=2
  else
    W=1
  fi
}

# 依顯示寬度截斷到 $2 欄，放不下時保留一欄給 …；結果放在 OUT
truncw() {
  local s=$1 w=$2 i ch cp used=0
  OUT=""
  (( w < 1 )) && return
  for (( i = 0; i < ${#s}; i++ )); do
    ch=${s:i:1}
    printf -v cp '%d' "'$ch"
    cw "$cp"
    (( used + W > w - 1 )) && break
    OUT+=$ch
    (( used += W ))
  done
  OUT+="…"
}

while IFS=$'\x1f' read -r pre main post fixed mainw color; do
  if [[ -z $main ]]; then
    printf '%s\n' "$pre$post"
    continue
  fi
  avail=$(( COLS - fixed ))
  if (( mainw <= avail )); then
    OUT=$main
  else
    truncw "$main" "$avail"
  fi
  [[ -n $OUT ]] && OUT="${ESC}[38;2;${color}m${OUT}${ESC}[0m"
  printf '%s\n' "$pre$OUT$post"
done < "$VIEW"
