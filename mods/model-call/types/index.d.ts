// model-call 的狀態契約：band 繪製時讀的值，都在這裡宣告。

// 一次已完成的工具呼叫，或一段思考。
export type HistItem =
  | {
      kind: 'tool'
      name: string
      param: string
      attr: string
      isError: boolean
      ms: number      // 執行耗時（tool.call 進出之間）
      genMs: number   // 參數生成耗時（串流中 tool 區塊開始到結束）
      at: number      // 開始時間，用來與思考混排
      add?: number    // Edit / Write 新增的行數
      del?: number    // Edit / Write 刪除的行數
    }
  | { kind: 'think'; ms: number; at: number }
  // 一段文字回覆；只有接在思考後面的才畫出來（帶著那段思考的秒數）。
  | { kind: 'reply'; ms: number; chars: number; at: number }
  // 新的一輪從這裡開始；紀錄跨輪保留，靠它分出輪與輪。
  | { kind: 'divider'; at: number }

// 正在執行的工具。
export type Running = {
  id: string
  name: string
  param: string
  attr: string
  start: number
  genMs: number
  waitingSince?: number   // 權限對話框跳出的時間；有值 = 正在等使用者核准
}

// 執行中的子代理：它自己的 tool.call 帶著 agentId，用來看它在裡面做什麼。
export type AgentLive = {
  id: string              // agentId
  parentId: string        // 主線那次 Agent 呼叫的 tool_use_id
  type: string            // subagent_type
  desc: string            // Agent 呼叫的 description
  calls: number           // 已經用了幾次工具
  cur: { name: string; param: string; start: number } | null
  lastEventAt: number
}

// 串流當下在生成什麼；null = 這一步沒有在串流。
export type Live = {
  phase: 'request' | 'thinking' | 'text' | 'tool'
  since: number
  id?: string
  name?: string
  param?: string
  chars: number
  lines?: number   // Write / Edit 生成中的內容已有幾行
}

export type Turn = {
  startedAt: number
  isRunning: boolean
  endedAt?: number             // 這一輪結束的時間
  isAborted?: boolean          // 這一輪是被中斷（esc）結束的
  lastEventAt: number          // 「思考中 · 耗時」從這裡起算
  attr: string                 // 本輪最近一次載入的 skill，充當工具的歸屬
  counts: {
    builtin: string[]
    skill: string[]
    mcp: string[]
    agent: string[]
    hook: string[]
    think: number
  }
  live: Live | null
  running: Running[]
  agents: AgentLive[]
  hist: HistItem[]             // 舊的在前；跨輪保留，不隨新的一輪清空
}

declare module 'claude-code' {
  interface PluginState {
    'model-call': { turn: Turn | null }
  }
}
