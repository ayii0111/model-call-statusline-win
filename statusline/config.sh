#!/usr/bin/env bash
# statusline-model-call —— 使用者設定檔
#
# 安裝後位置：~/.claude/statusline-model-call/config.sh
# 這個檔案是「你的」，重跑 install.sh 更新時不會被覆蓋。
#
# 下面所有項目預設都被註解掉 —— 拿掉 # 才會生效。
# 沒動任何一行的話，行為就是本工具的預設值。


# ============================================================
# 排除規則
# ============================================================
# 填入的是「純關鍵字」不是正則：目標字串只要含有其中任一個關鍵字，
# 該筆就整個不算進統計。不用跳脫，寫什麼就比對什麼，大小寫要一致。
#
# 一個類別可以填多個關鍵字，任一命中即排除。
# 某類別全被排光時，該區段整段不顯示。

# 🪝 hook —— 比對「hook 執行的指令全文 + 事件名」
#
# hook 紀錄沒有「誰註冊的」這種欄位，但每筆都帶著它實際執行的指令，
# 第三方工具的指令裡通常含有自己的安裝路徑，比對那段就能精準排掉，
# 而且不會誤傷同名事件底下你自己的 hook。
#
# 例：排掉 Orca 註冊的所有 hook（它的指令含 ~/.orca/agent-hooks/）
# EXCLUDE_HOOK=( ".orca/agent-hooks" )
#
# 個人設定（取自 macOS 的 config.sh）
EXCLUDE_HOOK=(".orca/agent-hooks" "separator.sh")
#
# 例：同時排掉 Orca，並且不看失敗事件
# EXCLUDE_HOOK=( ".orca/agent-hooks" "PostToolUseFailure" )

# 🔧 內建工具 —— 比對工具名
# EXCLUDE_TOOL=( "TodoWrite" )

# 🎯 skill 與 slash command —— 比對兩者的名稱
# EXCLUDE_SKILL=( "artifact-design" )

# 🔌 MCP —— 比對 server 名（mcp__<server>__<tool> 的中間那段）
# EXCLUDE_MCP=( "claude_ai_Notion" )

# 🤖 subagent —— 比對 subagent 名
# EXCLUDE_AGENT=( "general-purpose" )


# ============================================================
# 第二行（當前狀態）與第三行（上一個工具）
# ============================================================
#   ⏳ zsh-rule ▸ Bash  檢查專案 git 狀態  ·  12s   ← 第二行：當前
#   ✔ Read  model-call.sh  ·  1s                   ← 第三行：上一個
#      歸屬(暗)  工具   主參數(亮)          耗時(暗)
#
# 歸屬 = 觸發這次呼叫的 skill（attributionSkill），沒有就整段省略。
# 主參數 = Bash/Agent 取 description，其餘取各自的識別欄位
#          （Read/Edit 取檔名、Grep 取 pattern、WebSearch 取 query、
#            WebFetch 取 host、Skill 取 skill 名、MCP 取 tool 段）。
#
# 第二行沒有工具在跑、但這一輪還沒結束時會顯示「思考中 · 耗時」。
# 第三行帶成敗：✔ 成功（霧綠）／✘ 失敗（磚紅，來自 is_error）。
# 沒有內容的行整行不印，所以 statusLine 會在一到三列之間伸縮。

# 設為 0 就不輸出第二行（當前狀態）
# SHOW_INFLIGHT=0

# 設為 0 就不輸出歷史那幾行
# SHOW_LAST=0

# 展開時顯示幾筆歷史（收合時固定 1 筆）
# HISTORY_LINES=5
HISTORY_LINES=10   # 個人設定（取自 macOS 的 config.sh）

# 展開／收合預設跟著忙閒走：這一輪還在跑就展開、收工就收合。
# 想改就用 slash command（純本機，不會呼叫模型）：
#
#   /model-call-expand            暫時切換 —— 下一則指示送出就失效
#   /model-call-expand expand     持續展開模式
#   /model-call-expand collapse   持續收合模式
#   /model-call-expand auto       回到自動（預設）
#
# 「暫時」與「持續」分開，是因為它們是不同的需求：暫時是「我現在想多看
# 兩眼」，持續是「我就是要它一直這樣」。混在一起的話，想長期固定的人
# 會發現設定莫名其妙被還原。
# FOLD_FILE="$CLAUDE_DIR/statusline-model-call/fold"

# 主參數預設依終端寬度自動塞滿該行，放不下才截斷加 …（CJK 以兩欄計）
# 想另外設上限就填顯示欄數，0 = 不設上限
# INFLIGHT_MAXLEN=40

# 行尾保留幾欄（右緣被吃掉時調大）
# LINE_MARGIN=4


# ============================================================
# 配色（"R;G;B" truecolor）
# ============================================================
# C_PREFIX="204;113;120"   # #CC7178 前綴 ⏵⏵ model-call
# C_SPIN="189;237;224"     # #BDEDE0 loading 動畫 / ⏳
# C_DIM="124;135;156"      # ×次數、在途的歸屬與耗時
# C_SEP="76;86;106"        # 分隔線 │ ▸ ·
# C_TOOL="155;166;190"     # 工具名（中間那層）
# C_MAIN="220;223;228"     # 主參數（最亮的一層）
# C_OK="140;173;145"       # 第三行的 ✔
# C_ERR="203;115;115"      # 第三行的 ✘

# 色盤依「實際出現的區段順序」由前往後取用，不綁定類別。
# 例如只有 🔧 和 🪝 有內容時，🔧 取第 1 色、🪝 取第 2 色。
# PALETTE=(
#   "237;194;196"  # #EDC2C4 淡粉
#   "164;190;243"  # #A4BEF3 霧藍
#   "199;217;183"  # #C7D9B7 淡綠
#   "155;194;200"  # #9BC2C8 霧青
#   "190;183;164"  # #BEB7A4 灰卡其
# )


# ============================================================
# 其他
# ============================================================
# loading 動畫的 frame 序列；刪掉最後的空拍即成三格連續循環
# SPINNER_FRAMES=(".  " ".. " "..." "   ")

# 設為 1 會忽略真實資料，輸出涵蓋全部五個類別的假資料，方便一次檢視所有顏色
# FAKE_DEMO=1
