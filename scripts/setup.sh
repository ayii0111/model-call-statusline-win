#!/usr/bin/env bash
# model-call-statusline-win 的 settings.json／腳本部分，由 install.ps1、uninstall.ps1 透過 Git Bash 呼叫
#
#   setup.sh install    放置腳本與設定檔、接上 statusLine、註冊 /model-call-expand
#   setup.sh uninstall  拿掉 statusLine（或統一入口裡本工具那一列）、指令與 hook、腳本
#
# 與 macOS 版 install.sh／uninstall.sh 的第 2～4 部分相同，另外處理和 buty-statusline 的共存：
#   - statusLine 只合併 type／command，不整個覆蓋（保留 buty 設的 refreshInterval 0）；
#     refreshInterval 只在原本沒有時設成 1（model-call 的讀秒與閃爍要靠它）
#   - 統一入口裡沒有標記的 model-call 列（buty 安裝時把原指令包進入口檔留下的）也一併清掉，
#     避免重裝後重複、移除後留下指向已刪除腳本的列
#   - buty 的 refresh-all.sh 正在背景改 settings.json 時先等它結束，免得兩邊互相覆蓋
set -e

NAME="statusline-model-call"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/statusline"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
SETTINGS="$CLAUDE_DIR/settings.json"
TOOL_DIR="$CLAUDE_DIR/$NAME"
WRAPPER="$CLAUDE_DIR/statusline-wrapper.sh"
BEGIN_MARK="# >>> $NAME >>>"
END_MARK="# <<< $NAME <<<"
REFRESH_LOCK="$HOME/.claude/coralline/refresh-all.lock"   # buty-statusline 的鎖
PATH="$TOOL_DIR/bin:$PATH"

winpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
SELF_CMD="bash \"$(winpath "$TOOL_DIR")/model-call-view.sh\""
HOOK_CMD="bash \"$(winpath "$TOOL_DIR")/model-call-expand-hook.sh\""
WRAPPER_CMD="bash \"$(winpath "$WRAPPER")\""

command -v jq >/dev/null 2>&1 || { echo "x jq not found" >&2; exit 1; }

squote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

wait_refresh() {  # buty 的 refresh-all 持有鎖時最多等 60 秒
  local i=0
  while [ -d "$REFRESH_LOCK" ] && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
}

jq_settings() {  # Windows 版 jq 輸出 CRLF，去掉 CR
  local tmp
  tmp=$(mktemp)
  jq "$@" "$SETTINGS" | tr -d '\r' > "$tmp"
  mv "$tmp" "$SETTINGS"
}

strip_block() {  # 入口檔拿掉本工具的 marker 區塊與未標記的 model-call 列
  awk -v b="$BEGIN_MARK" -v e="$END_MARK" -v n="$NAME/" '
    $0 == b { skip = 1; next }
    skip && $0 == e { skip = 0; next }
    skip { next }
    /^run / && index($0, n) { next }
    { print }
  ' "$WRAPPER" | cat -s
}

do_install() {
  mkdir -p "$TOOL_DIR" "$CLAUDE_DIR/commands"
  for f in model-call-view.sh fold.sh model-call-expand-hook.sh; do cp "$SRC/$f" "$TOOL_DIR/$f"; done
  rm -f "$TOOL_DIR/model-call-view-json.sh"
  echo "  + scripts: $TOOL_DIR"
  if [ -f "$TOOL_DIR/config.sh" ]; then
    echo "  = config kept: $TOOL_DIR/config.sh"
  else
    cp "$SRC/config.sh" "$TOOL_DIR/config.sh"
    echo "  + config added: $TOOL_DIR/config.sh"
  fi
  cp "$SRC/model-call-expand.md" "$CLAUDE_DIR/commands/model-call-expand.md"

  wait_refresh
  [ -f "$SETTINGS" ] || printf '{}\n' > "$SETTINGS"
  cp "$SETTINGS" "$SETTINGS.bak-$NAME"
  local prev new_cmd tmp
  prev=$(jq -r '.statusLine.command // empty' "$SETTINGS" | tr -d '\r')

  append_block() {  # 本工具放在入口檔最後（buty 在第一列）
    tmp=$(mktemp)
    { strip_block; printf '\n%s\nrun %s\n%s\n' "$BEGIN_MARK" "$(squote "$SELF_CMD")" "$END_MARK"; } | cat -s > "$tmp"
    mv "$tmp" "$WRAPPER"
  }

  case "$prev" in
    *statusline-wrapper.sh*)
      [ -f "$WRAPPER" ] || { echo "x statusLine points to $WRAPPER but it does not exist" >&2; exit 1; }
      append_block
      new_cmd="$prev"
      echo "  + added to the shared statusline wrapper: $WRAPPER"
      ;;
    ""|*"$NAME/"*)
      new_cmd="$SELF_CMD"
      ;;
    *)
      cat > "$WRAPPER" <<'WRAPPER_HEAD'
#!/usr/bin/env bash
# statusline-wrapper —— statusLine 統一入口
#
# 每個工具一行 run '<指令>'，由上而下依序輸出，各自佔一列。
# stdin（CC 給的 statusLine JSON）只能讀一次，故先緩存再分別餵給每個工具。
#
# 帶 marker 的區塊由各工具的 install / uninstall 腳本自行維護，請勿手動編輯。

input=$(cat)
run() { printf '%s' "$input" | eval "$1"; }

WRAPPER_HEAD
      printf 'run %s\n' "$(squote "$prev")" >> "$WRAPPER"
      append_block
      new_cmd="$WRAPPER_CMD"
      echo "  + existing statusLine kept in a shared wrapper: $WRAPPER"
      echo "    (previous command: $prev)"
      ;;
  esac

  # buty-statusline 在的話 refreshInterval 歸它管（0，由 refresh-all.sh 視需要補上），這裡不碰；
  # claude plugin install 會把值為 0 的欄位拿掉，所以不能用「有沒有這個欄位」判斷 buty 在不在
  local default='{ "refreshInterval": 1 }'
  if [[ $prev == *"/.claude/coralline/statusline.sh"* ]] || { [ -f "$WRAPPER" ] && grep -q '/\.claude/coralline/statusline\.sh' "$WRAPPER"; }; then
    default='{}'
  fi
  jq_settings --arg cmd "$new_cmd" --arg hook "$HOOK_CMD" --argjson def "$default" '
    .statusLine = ($def + (.statusLine // {}) + { type: "command", command: $cmd })
    | .hooks //= {}
    | .hooks.UserPromptExpansion =
        (((.hooks.UserPromptExpansion // []) | map(select(.matcher != "model-call-expand")))
         + [{ matcher: "model-call-expand", hooks: [{ type: "command", command: $hook, timeout: 10 }] }])'
  echo "  + statusLine: $new_cmd (refreshInterval $(jq -r .statusLine.refreshInterval "$SETTINGS" | tr -d '\r'))"
  echo "  + /model-call-expand registered"
}

do_uninstall() {
  wait_refresh
  local prev="" drop=0 tmp
  [ -f "$SETTINGS" ] && prev=$(jq -r '.statusLine.command // empty' "$SETTINGS" | tr -d '\r')
  case "$prev" in
    *statusline-wrapper.sh*)
      if [ -f "$WRAPPER" ]; then
        tmp=$(mktemp)
        strip_block > "$tmp"
        mv "$tmp" "$WRAPPER"
        echo "  - removed from the shared statusline wrapper: $WRAPPER"
        if ! grep -q '^run ' "$WRAPPER"; then
          rm -f "$WRAPPER"
          drop=1
        fi
      fi
      ;;
    *"$NAME/"*)
      drop=1
      ;;
  esac
  if [ -f "$SETTINGS" ]; then
    cp "$SETTINGS" "$SETTINGS.bak-$NAME"
    [ "$drop" = 1 ] && jq_settings 'del(.statusLine)' && echo "  - statusLine removed from settings.json"
    jq_settings '
      if (.hooks.UserPromptExpansion? | type) == "array" then
        .hooks.UserPromptExpansion |= map(select(.matcher != "model-call-expand"))
        | if (.hooks.UserPromptExpansion | length) == 0 then del(.hooks.UserPromptExpansion) else . end
      else . end'
  fi
  rm -f "$CLAUDE_DIR/commands/model-call-expand.md"
  echo "  - /model-call-expand removed"
  rm -f "$TOOL_DIR/model-call-view.sh" "$TOOL_DIR/model-call-view-json.sh" "$TOOL_DIR/fold.sh" \
        "$TOOL_DIR/model-call-expand-hook.sh" "$TOOL_DIR/fold"
  rm -rf "$TOOL_DIR/view" "$TOOL_DIR/live"
  # bin\jq.exe 由 uninstall.ps1 在這支結束後刪除（這支自己還在用）
  return 0
}

case "${1:-}" in
  install) do_install ;;
  uninstall) do_uninstall ;;
  *) echo "usage: setup.sh install|uninstall" >&2; exit 2 ;;
esac
