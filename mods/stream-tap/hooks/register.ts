// stream-tap —— 旁聽模型串流，把即時狀態寫給 statusline-model-call 讀
//
// transcript 以「區塊」為單位落地：Write 的參數（整份檔案）要等串流完才寫入，
// 生成那段時間狀態列看不到任何東西。這裡在 CC 程序內接 turn.step 的 chunk，
// 每一段都原樣往上交，只在旁邊記下「現在在生成什麼」。
//
// 輸出：$CLAUDE_DIR/statusline-model-call/live/<session_id>.json
//   live   當前這一步的階段（request / thinking / text / tool / done）
//   recent 已結束的區塊（思考、文字、工具參數生成）各自花了多久
//
// 原則：不改寫任何 chunk、不 await 寫檔、旁聽出錯就放著不管。

import type { Register } from 'claude-code'

type Phase = 'request' | 'thinking' | 'text' | 'tool' | 'done'

type Rec = {
  kind: 'thinking' | 'text' | 'tool'
  start: number
  end: number
  chars: number
  id?: string
  name?: string
  param?: string
}

type Live = {
  phase: Phase
  since: number
  step: number
  effort?: string | number
  chars: number
  id?: string
  name?: string
  param?: string
}

// 只保留最近幾筆，檔案大小固定。
const KEEP = 40
// 同一階段內（例如工具參數一直在長）兩次寫檔的最短間隔。
const THROTTLE_MS = 300

// 主參數：從「還沒收完的 JSON」裡撈出優先級最高、且已完整的字串欄位。
// 順序與 model-call.sh 的 mainparam 一致。回傳 [值, 優先級]，數字越小越優先。
// 參數是依序吐出的，Bash 的 command 會比 description 先到，所以撈到之後
// 還要繼續看，等更優先的欄位出現就換掉。
const PARAM_KEYS = ['description', 'file_path', 'notebook_path', 'pattern', 'query', 'url', 'skill', 'subagent_type', 'command']

function pickParam(json: string, below: number): [string, number] | undefined {
  for (const [rank, k] of PARAM_KEYS.entries()) {
    if (rank >= below) return undefined
    const m = json.match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`))
    const raw = m?.[1]
    if (raw !== undefined) {
      let v: string
      try { v = JSON.parse(`"${raw}"`) } catch { v = raw }
      // 未收完的 JSON 字串裡，Windows 路徑的反斜線還是跳脫形式（\\），兩種都當分隔
      if (k === 'file_path' || k === 'notebook_path') v = v.split(/[\\/]+/).pop() ?? v
      if (k === 'url') v = v.replace(/^https?:\/\//, '').split('/')[0] ?? v
      return [v, rank]
    }
  }
  return undefined
}

// 每個 session 一份狀態；mod 重新載入時歸零，不影響正確性。
const sessions = new Map<string, { live: Live; recent: Rec[]; path: string; lastWrite: number; writing: Promise<void> }>()

export const register: Register = on => {
  on('turn.step', async function* ($, e, next) {
    // subagent 的串流不算主線，直接放行。
    if (e.agentId !== undefined) return yield* next(e)

    let s: ReturnType<typeof sessions.get>
    try {
      const sid = await $.session.id()
      s = sessions.get(sid)
      if (!s) {
        const base = (await $.env.get('CLAUDE_CONFIG_DIR')) ??
          `${(await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))}/.claude`
        s = {
          live: { phase: 'request', since: Date.now(), step: 0, chars: 0 },
          recent: [],
          path: `${base}/statusline-model-call/live/${sid}.json`,
          lastWrite: 0,
          writing: Promise.resolve(),
        }
        sessions.set(sid, s)
      }
    } catch {
      return yield* next(e)
    }
    const st = s

    // 寫檔排成一條鏈，後寫的蓋前面；不 await，串流不等它。
    const flush = (force: boolean) => {
      const now = Date.now()
      if (!force && now - st.lastWrite < THROTTLE_MS) return
      st.lastWrite = now
      const text = JSON.stringify({ v: 1, updated: now, live: st.live, recent: st.recent })
      st.writing = st.writing.then(() => $.fs.write(st.path, text)).catch(() => {})
    }

    // 目前開著的區塊（以 chunk 的 index 區分）。
    let open: { index: number; rec: Rec; json: string; rank: number } | undefined

    const close = (now: number) => {
      if (!open) return
      open.rec.end = now
      st.recent.push(open.rec)
      if (st.recent.length > KEEP) st.recent.splice(0, st.recent.length - KEEP)
      open = undefined
    }

    const begin = (index: number, rec: Rec) => {
      close(rec.start)
      open = { index, rec, json: '', rank: PARAM_KEYS.length }
      st.live = { phase: rec.kind, since: rec.start, step: e.index, effort: e.effort, chars: 0, id: rec.id, name: rec.name }
      flush(true)
    }

    const see = (c: any) => {
      const now = Date.now()
      switch (c.kind) {
        case 'thinking':
        case 'text':
          if (!open || open.index !== c.index || open.rec.kind !== c.kind)
            begin(c.index, { kind: c.kind, start: now, end: now, chars: 0 })
          open!.rec.chars += c.text.length
          st.live.chars = open!.rec.chars
          flush(false)
          break
        case 'tool':
          begin(c.index, { kind: 'tool', start: now, end: now, chars: 0, id: c.id, name: c.name })
          break
        case 'input':
          if (open && open.index === c.index && open.rec.kind === 'tool') {
            open.json += c.json
            open.rec.chars = open.json.length
            st.live.chars = open.json.length
            // 已經拿到最優先的 description 就不必再掃。
            if (open.rank > 0) {
              const p = pickParam(open.json, open.rank)
              if (p !== undefined) {
                [open.rec.param, open.rank] = p
                st.live.param = p[0]
                flush(true)
                break
              }
            }
            flush(false)
          }
          break
        case 'stop':
          close(now)
          st.live = { phase: 'done', since: now, step: e.index, effort: e.effort, chars: 0 }
          flush(true)
          break
      }
    }

    st.live = { phase: 'request', since: Date.now(), step: e.index, effort: e.effort, chars: 0 }
    flush(true)

    // 手動迭代而非 yield*：要在每一段經過時看一眼，同時拿到最後的回傳值。
    const it = next(e)[Symbol.asyncIterator]()
    let done = false
    try {
      while (true) {
        const r = await it.next()
        if (r.done) {
          done = true
          try {
            close(Date.now())
            if (st.live.phase !== 'done') {
              st.live = { phase: 'done', since: Date.now(), step: e.index, effort: e.effort, chars: 0 }
            }
            flush(true)
          } catch {}
          return r.value
        }
        try { see(r.value) } catch {}
        yield r.value
      }
    } finally {
      // 被中斷（esc）時也要把底下的串流收掉，並標成結束。
      if (!done) {
        await it.return?.(undefined as any)
        try {
          close(Date.now())
          st.live = { phase: 'done', since: Date.now(), step: e.index, effort: e.effort, chars: 0 }
          flush(true)
        } catch {}
      }
    }
  })
}
