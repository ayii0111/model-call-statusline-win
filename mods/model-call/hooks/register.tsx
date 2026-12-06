/*
## 指令功能概述:
model-call 在 statusLine 即時顯示本輪調用了哪些工具、skill、hook（由事件驅動，寫到檔案再由 statusline 腳本印出）。
以下兩個指令用來翻看調用紀錄與切換歷史區的展開／收合；兩者都不算新的一輪，不會洗掉當前的累計列。

## 所屬 plugin:
model-call (v0.2.0，plugins-hybrid marketplace)

## 指令用法:
- 指令抽象格式: /calls [輪數|all] | /fold [expand|collapse|auto]
- /calls: 列出最近 1 輪的工具調用紀錄
- /calls <輪數>: 列出最近 N 輪的調用紀錄（舊的在上）；resume 或重開後，之前的紀錄不會保留
- /calls all: 列出本 session 全部輪次的調用紀錄
- /fold: 以目前看到的狀態為準，在「持續展開」與「持續收合」之間切換，只用 toast 告知（對話進行中可用，適合綁熱鍵）
- /fold expand: 持續展開
- /fold collapse: 持續收合
- /fold auto: 回到自動模式（在跑時展開、收工時收合）
*/
// model-call —— 在 statusLine 顯示本輪調用了什麼
//
// 這是 statusline-model-call 的 mod 版。累計列在最上面，紀錄由上往下長：
//
//   ⏵⏵ model-call  🔧 Bash×3 Read×2 │ 🎯 zsh-rule │ 🪝 PreToolUse×3  [展開]   ← 本輪累計
//    ✔ Read  model-call.sh  ·  思考 8s + 執行 1s                       ← 紀錄（舊的在上）
//    ● zsh-rule ▸ Write  review.py  ·  生成中 120 行  ·  12s         ← 進行中（● 每秒閃爍）
//
// 差別在資料來源：舊版每秒解析整份 transcript，而 transcript 以「區塊」為單位
// 落地，Write 生成檔案內容的那段時間什麼都看不到。這裡全部改由事件驅動：
//   prompt.submit / turn.start / turn.complete  —— 這一輪的起訖
//   turn.step（串流）                           —— 正在思考、回覆，或生成哪個工具的參數
//   tool.call                                    —— 工具的開始、結束、成敗
//   skill.prompt                                 —— 歸屬的 skill
//   classic.*                                    —— settings 裡的 hook
//
// mod 自己不畫：把組好的各列（文字 + 顏色）寫到 VIEW_DIR/<session_id>.json，
// 由 statusline/model-call-view.sh 每秒讀出來，依當下終端寬度截斷後印出。
// 位置因此與舊版相同，在 statusLine 裡、其他工具那一行的下面。
//
// 設定沿用舊版的 ~/.claude/statusline-model-call/config.sh（排除清單、配色、筆數）。
// 展開收合與舊版相同：預設跟著忙閒走（在跑=展開、收工=收合），
// fold 檔（fold.sh 寫的）可以暫時或持續覆寫。

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { HistItem, Turn } from '../types'

const turnAtom = atom({ plugin: 'model-call', key: 'turn' } as const, null)

// 紀錄保留的筆數（含分隔線）。狀態列只看最近一兩輪，多留是給 /calls 往回翻。
const HIST_KEEP = 400
const COMMAND = 'calls'
const FOLD_COMMAND = 'fold'
const STREAM_THROTTLE_MS = 300
// 寫檔的最短間隔；期間的變化留到下一次時鐘再寫。statusLine 每秒才讀一次，再密也沒用。
const VIEW_THROTTLE_MS = 250

// ============================================================
// 設定：預設值與舊版 model-call.sh 相同，config.sh 有寫就覆寫
// ============================================================
type Config = {
  prefix: string; spin: string; dim: string; sep: string
  tool: string; main: string; ok: string; err: string
  palette: string[]
  spinner: string[]
  showInflight: boolean; showLast: boolean
  maxlen: number; histLines: number; thinkMinSec: number
  ex: { hook: string[]; tool: string[]; skill: string[]; mcp: string[]; agent: string[] }
}

const DEFAULTS: Config = {
  prefix: '204;113;120', spin: '189;237;224', dim: '124;135;156', sep: '76;86;106',
  tool: '155;166;190', main: '220;223;228', ok: '140;173;145', err: '203;115;115',
  palette: ['237;194;196', '164;190;243', '199;217;183', '155;194;200', '190;183;164'],
  spinner: ['.  ', '.. ', '...', '   '],
  showInflight: true, showLast: true,
  maxlen: 0, histLines: 5, thinkMinSec: 1,
  ex: { hook: [], tool: [], skill: [], mcp: [], agent: [] },
}

// 只認 config.sh 用得到的兩種寫法：NAME=值 與 NAME=( "a" "b" )。
function parseConfig(src: string): Config {
  const text = src.split('\n').map(l => (/^\s*#/.test(l) ? '' : l.replace(/\s+#.*$/, ''))).join('\n')
  const arrays: Record<string, string[]> = {}
  for (const m of text.matchAll(/^\s*(\w+)=\(([\s\S]*?)\)/gm)) {
    const name = m[1]
    if (name === undefined) continue
    arrays[name] = [...(m[2] ?? '').matchAll(/"([^"]*)"|'([^']*)'/g)].map(x => x[1] ?? x[2] ?? '')
  }
  const scalars: Record<string, string> = {}
  for (const m of text.matchAll(/^\s*(\w+)=(?!\()("([^"]*)"|'([^']*)'|(\S+))/gm)) {
    const name = m[1]
    if (name === undefined) continue
    scalars[name] = m[3] ?? m[4] ?? m[5] ?? ''
  }
  const s = (k: string, d: string) => scalars[k] ?? d
  const n = (k: string, d: number) => (scalars[k] !== undefined && /^\d+$/.test(scalars[k]!) ? Number(scalars[k]) : d)
  const a = (k: string, d: string[]) => arrays[k] ?? d
  return {
    prefix: s('C_PREFIX', DEFAULTS.prefix), spin: s('C_SPIN', DEFAULTS.spin),
    dim: s('C_DIM', DEFAULTS.dim), sep: s('C_SEP', DEFAULTS.sep),
    tool: s('C_TOOL', DEFAULTS.tool), main: s('C_MAIN', DEFAULTS.main),
    ok: s('C_OK', DEFAULTS.ok), err: s('C_ERR', DEFAULTS.err),
    palette: a('PALETTE', DEFAULTS.palette).filter(x => x.length > 0),
    spinner: a('SPINNER_FRAMES', DEFAULTS.spinner),
    showInflight: s('SHOW_INFLIGHT', '1') !== '0', showLast: s('SHOW_LAST', '1') !== '0',
    maxlen: n('INFLIGHT_MAXLEN', 0), histLines: n('HISTORY_LINES', 5), thinkMinSec: n('THINK_MIN_SEC', 1),
    ex: {
      hook: a('EXCLUDE_HOOK', []), tool: a('EXCLUDE_TOOL', []), skill: a('EXCLUDE_SKILL', []),
      mcp: a('EXCLUDE_MCP', []), agent: a('EXCLUDE_AGENT', []),
    },
  }
}

async function baseDir($: EngineInterface): Promise<string> {
  // Windows 從 PowerShell／cmd 啟動時通常沒有 HOME，改用 USERPROFILE（與 Git Bash 的 $HOME 同一個目錄）
  return (await $.env.get('CLAUDE_CONFIG_DIR')) ??
    `${(await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))}/.claude`
}

async function loadConfig($: EngineInterface): Promise<Config> {
  try {
    return parseConfig(await $.fs.read(`${await baseDir($)}/statusline-model-call/config.sh`))
  } catch {
    return DEFAULTS
  }
}

// 純關鍵字比對，含有任一個即排除。
const excluded = (s: string, list: string[]) => list.some(k => s.includes(k))

// ============================================================
// 主參數：與舊版 jq 的 mainparam 同一套優先序
// ============================================================
function mainParam(name: string, i: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  if (str(i.description)) return str(i.description)
  if (name.startsWith('mcp__')) return name.split('__')[2] ?? ''
  if (['Read', 'Edit', 'Write', 'NotebookEdit'].includes(name))
    return (str(i.file_path) || str(i.notebook_path)).split(/[\\/]/).pop() ?? ''
  if (name === 'Grep' || name === 'Glob') return str(i.pattern)
  if (name === 'WebSearch' || name === 'ToolSearch') return str(i.query)
  if (name === 'WebFetch') return str(i.url).replace(/^https?:\/\//, '').split('/')[0] ?? ''
  if (name === 'Skill') return str(i.skill)
  if (name === 'Task' || name === 'Agent') return str(i.subagent_type)
  return ''
}

// 串流中的參數是半截 JSON：撈出已完整的欄位，交給 mainParam 判斷。
// command 會比 description 先到，所以每次都重撈，等 description 出現就換掉。
const STREAM_KEYS = ['description', 'file_path', 'notebook_path', 'pattern', 'query', 'url', 'skill', 'subagent_type']

function streamParam(name: string, json: string): string {
  const got: Record<string, unknown> = {}
  for (const k of STREAM_KEYS) {
    const m = json.match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`))
    const raw = m?.[1]
    if (raw === undefined) continue
    try { got[k] = JSON.parse(`"${raw}"`) } catch { got[k] = raw }
  }
  return mainParam(name, got)
}

// Edit / Write 的增刪行數，取自結果的 structuredPatch。
// 新建的檔案 patch 可能是空的，那就整份內容都算新增。
const DIFF_TOOLS = ['Edit', 'Write']

function diffOf(name: string, result: unknown): { add: number; del: number } | undefined {
  if (!DIFF_TOOLS.includes(name) || typeof result !== 'object' || result === null) return undefined
  const r = result as { type?: string; content?: string; structuredPatch?: { lines?: string[] }[] }
  let add = 0, del = 0
  for (const hunk of r.structuredPatch ?? [])
    for (const l of hunk.lines ?? []) {
      if (l.startsWith('+')) add += 1
      else if (l.startsWith('-')) del += 1
    }
  if (add === 0 && del === 0 && r.type === 'create' && typeof r.content === 'string')
    add = r.content.length === 0 ? 0 : r.content.replace(/\n$/, '').split('\n').length
  return { add, del }
}

// MCP 顯示 server 段，其餘就是工具名本身。
const toolLabel = (name: string) => (name.startsWith('mcp__') ? name.split('__')[1] ?? name : name)

// ============================================================
// 狀態寫入
// ============================================================
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

// 新的一輪：累計歸零，紀錄則接續上一輪，中間插一條分隔線。
// 上一輪什麼都沒留下（或結尾已經是分隔線）就不必再插。
function freshTurn(now: number, prev: Turn | null): Turn {
  const hist = prev?.hist ?? []
  const last = hist[hist.length - 1]
  return {
    startedAt: now, isRunning: true, lastEventAt: now, attr: '',
    counts: { builtin: [], skill: [], mcp: [], agent: [], hook: [], think: 0 },
    live: null, running: [], agents: [],
    hist: last === undefined || last.kind === 'divider' ? hist : [...hist, { kind: 'divider', at: now }],
  }
}

async function mut($: EngineInterface, fn: (t: Turn) => void) {
  const r = await update($, turnAtom, t => {
    if (t === null) return t
    const c = clone(t)
    fn(c)
    if (c.hist.length > HIST_KEEP) c.hist.splice(0, c.hist.length - HIST_KEEP)
    return c
  })
  void publish($)
  return r
}

// 工具參數的生成時間：串流裡量到，tool.call 開始時取走。只是過渡用，放模組變數即可。
const genMs = new Map<string, number>()
// ============================================================
// settings hook 的計數
//
// mod 看得到 classic.<Event> 被觸發，但看不到「設定裡有沒有 hook 真的跑了」。
// 所以讀 settings 的 hooks，事件有對應、matcher 也吻合時，依指令條數計次。
// 舊版的排除規則比對「指令全文 + 事件名」，這裡照做。
// ============================================================
type HookEntry = { matcher?: string; hooks?: { command?: string }[] }

async function hookHits($: EngineInterface, event: string, tool: string | undefined, ex: string[]): Promise<number> {
  let all: Record<string, HookEntry[]> | undefined
  try { all = (await $.settings.read({ key: 'hooks' })) as Record<string, HookEntry[]> | undefined } catch { return 0 }
  let n = 0
  for (const entry of all?.[event] ?? []) {
    const m = entry.matcher ?? ''
    if (tool !== undefined && m !== '' && m !== '*') {
      let hit = false
      try { hit = new RegExp(`^(?:${m})$`).test(tool) } catch { hit = m === tool }
      if (!hit) continue
    }
    for (const h of entry.hooks ?? []) if (!excluded(`${h.command ?? ''} ${event}`, ex)) n += 1
  }
  return n
}

async function countHook($: EngineInterface, event: string, tool?: string) {
  try {
    const cfg = await loadConfig($)
    const n = await hookHits($, event, tool, cfg.ex.hook)
    if (n > 0) await mut($, t => { for (let k = 0; k < n; k++) t.counts.hook.push(event) })
  } catch {}
}

// ============================================================
// 顯示寬度（CJK、全形、emoji 佔兩欄），與舊版相同的區段
// ============================================================
function cw(c: number): number {
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x231a && c <= 0x231b) || (c >= 0x23e9 && c <= 0x23f3)
    || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
    || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6)
    || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1
}
const dwidth = (s: string) => [...s].reduce((w, ch) => w + cw(ch.codePointAt(0) ?? 0), 0)

function truncw(s: string, w: number): string {
  if (dwidth(s) <= w) return s
  if (w < 1) return ''
  let out = '', used = 0
  for (const ch of s) {
    const c = cw(ch.codePointAt(0) ?? 0)
    if (used + c > w - 1) break
    out += ch; used += c
  }
  return out + '…'
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`
}
const kchars = (n: number) => (n >= 1000 ? `${Math.floor(n / 100) / 10}k` : `${n}`)

// 一行 = 一串 [文字, 顏色 "R;G;B"]；第三格 1 = 主參數，放不下時由腳本截斷這一段。
// 寬度只有 statusLine 腳本知道（CC 呼叫它時帶 COLUMNS），所以截斷留給它做。
type Seg = [string, string] | [string, string, 1]
type Line = Seg[]

// 聚合成 "名稱×次數"（次數為 1 時省略），依名稱排序，與舊版 group_by 一致。
function tally(items: string[], c: string, dim: string): Line {
  const counts = new Map<string, number>()
  for (const x of [...items].sort()) counts.set(x, (counts.get(x) ?? 0) + 1)
  const out: Line = []
  let first = true
  for (const [name, k] of counts) {
    if (!first) out.push([' ', dim])
    first = false
    out.push([name, c])
    if (k > 1) out.push([`×${k}`, dim])
  }
  return out
}

// ============================================================
// 紀錄的整理與排版：狀態列與 /calls 共用
// ============================================================

// 工具那一行的耗時：思考 + 生成 + 執行。思考 = 呼叫這個工具之前的那段思考，
// 生成 = 模型把參數寫出來的時間，執行 = 工具實際跑的時間。
// 不到一秒的段落省略；只剩最後一段時就只寫秒數。文字回覆的最後一段叫「回覆」。
function timeTail(think: number, gen: number, exec: string, label = '執行'): string {
  const pre = [think >= 1000 ? `思考 ${fmt(think)}` : '', gen >= 1000 ? `生成 ${fmt(gen)}` : ''].filter(s => s !== '')
  return pre.length === 0 ? exec : [...pre, `${label} ${exec}`].join(' + ')
}

// 共用排版：<記號> <歸屬 ▸> <工具>  <主參數>  <+增 −刪>  ·  <尾巴>
// 主參數標成可截斷，吃掉剩下的寬度（印的那一方處理）；INFLIGHT_MAXLEN 的上限在這裡先套。
function rowOf(C: Config) {
  return (mark: string, markC: string, attr: string, name: string, param: string, tail: string,
          diff?: { add?: number; del?: number }, count = 1): Line => {
    const a = attr.includes(':') ? attr.split(':').pop() ?? attr : attr
    const times = count > 1 ? `×${count}` : ''
    const hasDiff = diff?.add !== undefined || diff?.del !== undefined
    const m = C.maxlen > 0 ? truncw(param, C.maxlen) : param
    const out: Line = [[mark, markC], [' ', C.dim]]
    if (a) out.push([a, C.dim], [' ▸ ', C.sep])
    out.push([toolLabel(name), C.tool])
    if (times) out.push([times, C.dim])
    if (m) out.push(['  ', C.dim], [m, C.main, 1])
    if (hasDiff) out.push(['  ', C.dim], [`+${diff?.add ?? 0}`, C.ok], [' ', C.dim], [`−${diff?.del ?? 0}`, C.err])
    if (tail) out.push(['  ·  ', C.sep], [tail, C.dim])
    return out
  }
}

type Item = Exclude<HistItem, { kind: 'divider' }>
type Merged = Item & { count: number; think: number }

// 依分隔線切成一輪一輪，舊的在前；at = 這一輪開始的時間（分隔線的時間）。
function splitTurns(hist: HistItem[]): { at: number; items: Item[] }[] {
  const all = [...hist].sort((x, y) => x.at - y.at)
  const turns: { at: number; items: Item[] }[] = [{ at: all[0]?.at ?? 0, items: [] }]
  for (const h of all) {
    if (h.kind === 'divider') turns.push({ at: h.at, items: [] })
    else turns[turns.length - 1]!.items.push(h)
  }
  return turns
}

// 思考後面接著工具或文字回覆：思考的秒數併進下一行（思考 + 生成 + 執行、
// 思考 + 回覆），不另佔一列。後面什麼都沒接的思考（被中斷等）才單獨成 ✻ 一列。
// 沒接在思考後面的文字回覆不畫：它不是調用，只是順口說明。
// 最後一段思考若還在等它的工具或回覆結束（isPending），先交給當前列帶著，
// 結束時當前列原地變成紀錄，秒數一路跟著，不會先冒出 ✻ 再縮掉。
//
// 同一輪裡對同一個檔案的 Edit / Write 再合併成一行：次數、增刪行數、耗時加總。
// 一行一行列出來只看得出「一直在改同一個檔」，合成一行反而有代表性。
// 合併只在同一輪之內，不跨輪。
function foldMerge(segs: Item[][], isPending: boolean): { merged: Merged[]; pendingThink: number } {
  let pendingThink = 0
  const folded = segs.map((seg, si) => {
    const out: Merged[] = []
    let carry: Extract<HistItem, { kind: 'think' }> | null = null
    for (const h of seg) {
      if (h.kind === 'think') {
        if (carry) out.push({ ...carry, count: 1, think: 0 })
        carry = h
        continue
      }
      if (h.kind !== 'reply' || carry) out.push({ ...h, count: 1, think: carry?.ms ?? 0 })
      carry = null
    }
    if (carry) {
      if (isPending && si === segs.length - 1) pendingThink = carry.ms
      else out.push({ ...carry, count: 1, think: 0 })
    }
    return out
  })

  const merged: Merged[] = []
  for (const seg of folded) {
    const byFile = new Map<string, Merged>()
    for (const h of seg) {
      if (h.kind === 'tool' && DIFF_TOOLS.includes(h.name) && h.param !== '') {
        const key = `${h.name}\u0000${h.param}`
        const m = byFile.get(key)
        if (m && m.kind === 'tool') {
          m.count += 1
          m.add = (m.add ?? 0) + (h.add ?? 0)
          m.del = (m.del ?? 0) + (h.del ?? 0)
          m.ms += h.ms
          m.genMs += h.genMs
          m.think += h.think
          m.isError = m.isError || h.isError
          m.at = h.at   // 排在最後一次修改的位置
          continue
        }
        byFile.set(key, h)
      }
      merged.push(h)
    }
  }
  merged.sort((x, y) => x.at - y.at)
  return { merged, pendingThink }
}

// 一筆紀錄 → 一列。圖示一律是單寬符號，貼齊左緣，與累計列的 ⏵⏵ 同一欄。
function recordLine(h: Merged, C: Config): Line {
  const row = rowOf(C)
  // 💭 是雙寬 emoji，與 ✔ ● 對不齊，思考改用單寬的 ✻（CC 自己的思考動畫也是它）。
  if (h.kind === 'think') return [['✻', C.spin], [' ', C.dim], ['思考', C.tool], ['  ·  ', C.sep], [fmt(h.ms), C.dim]]
  // 回覆不是調用，不用 ✔；✎（寫字）與 ✔ ✻ 同屬單寬的 Dingbats 符號，欄位對得齊。
  if (h.kind === 'reply') return row('✎', C.tool, '', '回覆', `${kchars(h.chars)} 字`, timeTail(h.think, 0, fmt(h.ms), '回覆'))
  return row(h.isError ? '✘' : '✔', h.isError ? C.err : C.ok, h.attr, h.name, h.param,
             timeTail(h.think, h.genMs, fmt(h.ms)), { add: h.add, del: h.del }, h.count)
}

// 一列 → 純文字，主參數依寬度截斷（與 model-call-view.sh 的做法相同）。
function plainLine(l: Line, cols: number): string {
  const fixed = l.filter(s => s[2] !== 1).reduce((w, s) => w + dwidth(s[0]), 0)
  return l.map(s => (s[2] === 1 ? truncw(s[0], cols - fixed) : s[0])).join('')
}

// ============================================================
// 組出要顯示的各列
// ============================================================
function buildLines(t: Turn | null, cfg: Config, isExpanded: boolean, now: number): Line[] {
  const C = cfg
  const lines: Line[] = []

  // ---- 累計列：最上面 ----
  const line1: Line = [['⏵⏵ model-call', C.prefix], ['  ', C.dim]]
  const segs = t === null ? [] : [
    { emoji: '🔧', items: t.counts.builtin },
    { emoji: '🎯', items: t.counts.skill },
    { emoji: '🔌', items: t.counts.mcp },
    { emoji: '🤖', items: t.counts.agent },
    { emoji: '🪝', items: t.counts.hook },
    { emoji: '💭', items: Array<string>(t.counts.think).fill('思考') },
  ].filter(s => s.items.length > 0)
  segs.forEach((s, i) => {
    if (i > 0) line1.push([' ', C.dim], ['│', C.sep], [' ', C.dim])
    line1.push([`${s.emoji} `, C.dim], ...tally(s.items, cfg.palette[i % cfg.palette.length] ?? cfg.dim, C.dim))
  })
  const isRunning = t?.isRunning === true
  if (segs.length === 0) line1.push(['-', C.dim])
  line1.push(['  ', C.dim], [isExpanded ? '[展開]' : '[收合]', C.dim])
  lines.push(line1)
  if (t === null) return lines

  const row = rowOf(cfg)
  // 進行中那一列（工具、思考都一樣）用一個閃爍的點，每秒亮暗交替，
  // 結束時原地換成紀錄的圖示：工具 ● → ✔ / ✘，思考 ● → ✻。
  // 紀錄列的圖示一律是單寬符號，貼齊左緣，與累計列的 ⏵⏵ 同一欄；● 與 ✔ 也在同一欄。
  const LIVE = Math.floor(now / 1000) % 2 === 0 ? '●' : ' '
  const phaseRow = (label: string, since: number): Line =>
    [[LIVE, C.spin], [' ', C.dim], [label, C.dim], ['  ·  ', C.sep], [fmt(now - since), C.dim]]
  // 還在等工具跑完的那段思考，由當前列帶著（見 foldMerge 的說明）。
  let pendingThink = 0

  // ---- 歷史：展開時 histLines 筆，收合時最近 1 筆；舊的在上、新的在下 ----
  if (cfg.showLast) {
    // 以輪（LLM 一次回覆到停止）為單位。分隔線就是輪的邊界。
    //   收工時：只顯示剛結束的這一輪。
    //   進行中：上一輪的先留著，這一輪的接在下面長；等這一輪停止才清掉上一輪。
    // 不在送出提問、或這一輪第一筆紀錄出現時就整批換掉，切換只發生在
    // 回覆停止這個本來就預期畫面會變的時間點。
    const segs = splitTurns(t.hist).map(s => s.items)
    const cur = segs[segs.length - 1] ?? []
    const prev = [...segs.slice(0, -1)].reverse().find(s => s.length > 0) ?? []
    const shownSegs = isRunning ? [prev, cur] : [[...segs].reverse().find(s => s.length > 0) ?? []]
    const hasLiveNext = t.running[0] !== undefined || t.live?.phase === 'tool' || t.live?.phase === 'text'
    const r = foldMerge(shownSegs, isRunning && hasLiveNext)
    pendingThink = r.pendingThink
    const merged = r.merged

    // 收合只留一筆：優先留最近一次真的調用的工具。最後一筆多半是收尾的回覆，
    // 只留它看不出這一輪做了什麼；整輪都沒有工具時才退回最後一筆。
    const lastTool = [...merged].reverse().find(h => h.kind === 'tool')
    const picked = isExpanded ? merged.slice(-cfg.histLines) : lastTool ? [lastTool] : merged.slice(-1)
    for (const h of picked) lines.push(recordLine(h, cfg))
  }

  // ---- 當前：接在紀錄下方 ----
  // 進行中的這一列結束時，會原地變成最新的一筆紀錄（工具 → ✔、思考 → ✻），
  // 一進一出列數不變，所以不需要另外佔位。
  if (cfg.showInflight && isRunning) {
    const cur = t.running[0]
    const lv = t.live
    if (cur?.waitingSince !== undefined)
      lines.push(row(LIVE, C.spin, '等你核准', cur.name, cur.param, timeTail(pendingThink, 0, fmt(now - cur.waitingSince)).replace('執行 ', '等 ')))
    // 與結束後的紀錄同一種寫法，結束時只換圖示、秒數停住。
    else if (cur) lines.push(row(LIVE, C.spin, cur.attr, cur.name, cur.param, timeTail(pendingThink, cur.genMs, fmt(now - cur.start))))
    else if (lv?.phase === 'tool') {
      const size = lv.lines !== undefined ? `${lv.lines} 行` : `${kchars(lv.chars)} 字`
      const think = pendingThink >= 1000 ? `思考 ${fmt(pendingThink)} + ` : ''
      lines.push(row(LIVE, C.spin, t.attr, lv.name ?? '', lv.param ?? '', `${think}生成中 ${size}  ·  ${fmt(now - lv.since)}`))
    }
    else if (lv?.phase === 'thinking') lines.push(phaseRow('思考中', lv.since))
    // 回覆中：接在思考後面的，由思考中那一列原地轉成回覆中，帶著思考秒數，
    // 結束時再原地變成 ✔ 回覆。沒接在思考後面的不顯示：它不是調用。
    else if (lv?.phase === 'text') {
      if (pendingThink > 0)
        lines.push(row(LIVE, C.spin, '', '回覆中', `${kchars(lv.chars)} 字`, timeTail(pendingThink, 0, fmt(now - lv.since), '回覆')))
    }
    // 請求送出後、第一個片段到之前，遠端已經在讀對話、開始思考，一併算思考中。
    else if (lv?.phase === 'request') lines.push(phaseRow('思考中', lv.since))
    else lines.push(phaseRow('思考中', t.lastEventAt))

    // 子代理各佔一列，接在當前列下方：它是誰、在做哪件事、此刻用哪個工具。
    //   ↳ 🤖 Explore  找出設定檔 ▸ Grep  turn.step  ·  3s  ·  第 12 次
    for (const a of t.agents) {
      const head: Line = [[' ↳ ', C.sep],['🤖 ', C.dim], [a.type, C.tool]]
      if (a.desc) head.push(['  ', C.dim], [a.desc, C.dim])
      if (a.cur) {
        head.push([' ▸ ', C.sep], [toolLabel(a.cur.name), C.tool])
        if (a.cur.param) head.push(['  ', C.dim], [a.cur.param, C.main, 1])
        head.push(['  ·  ', C.sep], [fmt(now - a.cur.start), C.dim], ['  ·  ', C.sep], [`第 ${a.calls} 次`, C.dim])
      } else {
        head.push(['  ·  ', C.sep], [`思考中 ${fmt(now - a.lastEventAt)}`, C.dim])
        if (a.calls > 0) head.push(['  ·  ', C.sep], [`已用 ${a.calls} 次工具`, C.dim])
      }
      lines.push(head)
    }
  }
  return lines
}

// ============================================================
// 展開 / 收合（與舊版相同）
//
// 預設跟著忙閒走：在跑就展開、收工就收合（只留最近 1 筆）。
// fold 檔可以覆寫，內容分兩種：
//   temp:expanded / temp:collapsed  暫時 —— 檔案比本輪提問新才算數，下一輪自動失效
//   expanded      / collapsed       持續 —— 一直有效，直到刪掉檔案（回到自動）
// ============================================================
async function isExpandedNow($: EngineInterface, t: Turn | null): Promise<boolean> {
  const running = t?.isRunning === true
  try {
    const path = `${await baseDir($)}/statusline-model-call/fold`
    const st = await $.fs.stat(path)
    const raw = (await $.fs.read(path)).split('\n')[0]?.trim() ?? ''
    const isTemp = raw.startsWith('temp:')
    const want = raw.replace(/^temp:/, '')
    const isActive = !isTemp || (t !== null && st.mtimeMs > t.startedAt)
    if (isActive && want === 'expanded') return true
    if (isActive && want === 'collapsed') return false
  } catch {}
  return running
}

// ============================================================
// 給 statusLine 腳本的預先排版：VIEW_DIR/<session_id>.tsv
//
// statusLine 每秒呼叫一次腳本。舊做法是腳本用 jq 解析 view json，每次開好幾個程序；
// 這裡先把能做的都做完，腳本只用 bash 內建功能讀這份檔，不開任何程序。
// 每列一行，欄位以 \x1f 分隔（不用 tab：bash 的 read 會把連續 tab 併成一個，空欄位就錯位）：
//   前段（已上色） 主參數（純文字） 後段（已上色） 固定寬度 主參數寬度 主參數顏色
// 寬度依當下終端而定，只有腳本知道，所以主參數的截斷仍留給腳本做。
// 副檔名沿用 .tsv 只是表示「一列一筆」。
// ============================================================
const ESC = '\u001b'
const SEP = '\u001f'
const paintSeg = (text: string, c: string) => (text === '' ? '' : `${ESC}[38;2;${c}m${text}${ESC}[0m`)
const oneLine = (s: string) => s.replace(/[\t\r\n\u001f]/g, ' ')

function tsvLine(l: Line): string {
  let pre = '', post = '', main = '', mainC = '', fixed = 0, seen = false
  for (const s of l) {
    const text = oneLine(s[0])
    if (s[2] === 1 && !seen) { seen = true; main = text; mainC = s[1]; continue }
    fixed += dwidth(text)
    if (seen) post += paintSeg(text, s[1]); else pre += paintSeg(text, s[1])
  }
  return [pre, main, post, fixed, dwidth(main), mainC].join(SEP)
}

// ============================================================
// 寫出：VIEW_DIR/<session_id>.json（/calls 等用）與 .tsv（statusLine 腳本用）
//
// 狀態一變就寫，但兩次之間至少隔 VIEW_THROTTLE_MS；被擋下的變化標成 dirty，
// 由時鐘補寫。在跑的時候時鐘每秒也寫一次，讓耗時與閃爍跟著動。
// 寫入排成一條鏈，後寫的蓋前面。
// ============================================================
let lastWrite = 0
let isDirty = false
let writing: Promise<void> = Promise.resolve()

// ============================================================
// 被 settings hook 擋下的提問（見 prompt.submit 的說明）
// ============================================================
// block 比 prompt.submit 早到時，多久之內的都算同一次提問
const BLOCK_WINDOW_MS = 3000
let blockedAt = 0
// prompt.submit 開新一輪之前的樣子；turn.start 到了就清掉
let beforeSubmit: { turn: Turn | null } | null = null

// 擋下有兩種寫法：decision:"block"（block）與 continue:false（preventContinuation）。
// 後者輸入框會清空，/code 就是用這種。
async function onPromptBlock<R extends { block?: string; preventContinuation?: true }>($: EngineInterface, r: R): Promise<R> {
  if (r.block === undefined && r.preventContinuation !== true) return r
  if (beforeSubmit !== null) {
    const { turn } = beforeSubmit
    beforeSubmit = null
    await update($, turnAtom, () => turn)
    void publish($, true)
  } else {
    blockedAt = Date.now()
  }
  return r
}

async function publish($: EngineInterface, force = false): Promise<void> {
  const now = Date.now()
  if (!force && now - lastWrite < VIEW_THROTTLE_MS) { isDirty = true; return }
  lastWrite = now
  isDirty = false
  try {
    const t = await read($, turnAtom)
    const cfg = await loadConfig($)
    const lines = buildLines(t, cfg, await isExpandedNow($, t), now)
    const base = `${await baseDir($)}/statusline-model-call/view/${await $.session.id()}`
    const text = JSON.stringify({ v: 1, updated: now, lines })
    const tsv = lines.map(tsvLine).join('\n') + '\n'
    writing = writing
      .then(() => $.fs.write(`${base}.json`, text))
      .then(() => $.fs.write(`${base}.tsv`, tsv))
      .catch(() => {})
  } catch {}
}

// ============================================================
// 註冊
// ============================================================
export const register: Register = on => {
  // ---- 時鐘：補寫被節流擋下的變化；在跑時每換一秒寫一次，耗時與閃爍才會動 ----
  on('session.start', async ($, e, next) => {
    let lastSec = 0
    $.clock.every(VIEW_THROTTLE_MS, () => {
      void (async () => {
        const sec = Math.floor(Date.now() / 1000)
        const t = await read($, turnAtom)
        if (isDirty || (t?.isRunning === true && sec !== lastSec)) {
          lastSec = sec
          await publish($, true)
        }
      })().catch(() => {})
    })
    void publish($, true)
    await $.command.register({
      name: COMMAND,
      description: '列出最近幾輪對話的工具調用紀錄（預設 1 輪；all = 全部）',
      argumentHint: '[輪數|all]',
    }).catch(() => {})
    await $.command.register({
      name: FOLD_COMMAND,
      description: '切換狀態列歷史區的展開／收合（持續有效；auto 回到跟著忙閒走）',
      argumentHint: '[expand|collapse|auto]',
      // agent 回覆途中按熱鍵也要立刻切換，不排到這一輪結束後
      immediate: true,
    }).catch(() => {})
    return next(e)
  })

  // ---- /calls [N|all]：把最近 N 輪的紀錄印在對話裡 ----
  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim()
    const want = arg === '' ? 1 : arg === 'all' ? Infinity : /^\d+$/.test(arg) ? Number(arg) : NaN
    if (!(want >= 1)) return { text: `用法：/${COMMAND} [輪數|all]，例如 /${COMMAND} 3` }

    const t = await read($, turnAtom)
    const cfg = await loadConfig($)
    const turns = splitTurns(t?.hist ?? []).filter(x => x.items.length > 0)
    if (turns.length === 0) return { text: '這個 session 還沒有調用紀錄（resume 或重開後，之前的紀錄不會保留）。' }

    const shown = turns.slice(-Math.min(want, turns.length))
    const cols = Math.max(40, e.presentation.columns - 4)
    const pad = (n: number) => String(n).padStart(2, '0')
    const when = (ms: number) => {
      const d = new Date(ms)
      return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    const out: string[] = []
    const note = want > turns.length && want !== Infinity ? `（只有 ${turns.length} 輪）` : ''
    out.push(`最近 ${shown.length} 輪的調用紀錄${note}，舊的在上`)
    shown.forEach((turn, i) => {
      const k = turns.length - shown.length + i + 1
      out.push('', `── 第 ${k} 輪 · ${when(turn.at)} ──`)
      const tools = turn.items.flatMap(h => (h.kind === 'tool' ? [toolLabel(h.name)] : []))
      if (tools.length > 0) out.push(`🔧 ${plainLine(tally(tools, cfg.dim, cfg.dim), cols)}`)
      const { merged } = foldMerge([turn.items], false)
      if (merged.length === 0) out.push('（沒有工具調用）')
      for (const h of merged) out.push(plainLine(recordLine(h, cfg), cols))
    })
    return { text: out.join('\n') }
  })

  // ---- /fold [expand|collapse|auto]：切換歷史區展開收合（給 opt+z 之類的熱鍵綁） ----
  // 與 fold.sh 同一份 fold 檔；不帶參數時在「持續展開 ⇄ 持續收合」間切換。
  // 不留輸出列，只用 toast 告知。
  on('command.run', { command: FOLD_COMMAND }, async ($, e) => {
    const path = `${await baseDir($)}/statusline-model-call/fold`
    let cur = ''
    try { cur = (await $.fs.read(path)).split('\n')[0]?.trim() ?? '' } catch {}
    const arg = e.args.trim()
    let next: string, label: string
    if (arg === 'expand') { next = 'expanded'; label = '持續展開' }
    else if (arg === 'collapse') { next = 'collapsed'; label = '持續收合' }
    else if (arg === 'auto') { next = 'auto'; label = '自動' }
    else {
      // 以「現在看到的」為準切換，且切成持續模式：之後每一輪都維持，直到再按一次或 /fold auto
      const t = await read($, turnAtom)
      const shown = await isExpandedNow($, t)
      next = shown ? 'collapsed' : 'expanded'
      label = shown ? '收合' : '展開'
    }
    await $.fs.write(path, `${next}\n`)
    void publish($, true)
    $.ui.toast(`model-call：${label}`)
    return {}
  })

  // ---- 一輪的開始：閒置時送出的提問（不是插進進行中那一輪的） ----
  //
  // 被 settings hook 擋下的提問（/model-call-expand、/code 這種在本機做完就
  // block 的指令）不會有 turn.start / turn.complete。照常開一輪就會卡在
  // 「思考中」一直讀秒，上一輪的紀錄也白白被洗掉。
  //
  // 擋下的消息不會出現在 prompt.submit 的結果（drop 是空的），只有 classic hook
  // 的結果看得到，而且兩者誰先到不一定，所以兩邊都接：
  //   block 先到 —— 記下時間，prompt.submit 看到剛被擋過就不開新的一輪
  //   block 後到 —— 新的一輪已經開了，退回開之前的樣子
  // turn.start 一到就代表提問真的送出去了，不必再退。
  on('prompt.submit', async ($, e, next) => {
    const r = await next(e)
    const isBlocked = r.drop !== undefined || Date.now() - blockedAt < BLOCK_WINDOW_MS
    blockedAt = 0
    if (isBlocked) return r
    // /calls、/fold 只是翻看或切換顯示，不算新的一輪，否則累計列與紀錄會被它洗掉。
    const cmdName = e.command?.name
    if (e.turnId === undefined && e.isMeta !== true && cmdName !== COMMAND && cmdName !== FOLD_COMMAND) {
      const now = Date.now()
      const cmd = e.command?.name
      const cfg = cmd !== undefined ? await loadConfig($) : DEFAULTS
      await update($, turnAtom, prev => {
        beforeSubmit = { turn: prev }
        const t = freshTurn(now, prev)
        if (cmd !== undefined && !excluded(cmd, cfg.ex.skill)) t.counts.skill.push(cmd)
        return t
      })
      void publish($)
    }
    return r
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      beforeSubmit = null
      const now = Date.now()
      await update($, turnAtom, t => {
        // 沒經過 prompt.submit 就開始的一輪（例如背景任務喚醒）也要有紀錄。
        if (t === null || !t.isRunning) return freshTurn(now, t)
        return t
      })
      void publish($)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await mut($, t => {
        t.isRunning = false
        t.endedAt = Date.now()
        t.isAborted = e.isAborted
        t.live = null
        t.running = []
        t.agents = []
        t.lastEventAt = Date.now()
      })
    }
    return next(e)
  })

  // ---- 歸屬：本輪最近一次載入的 skill ----
  on('skill.prompt', async ($, e, next) => {
    await mut($, t => { t.attr = e.skill })
    return next(e)
  })

  // ---- 串流：只旁聽，每一段原樣往上交 ----
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)

    const cfg = await loadConfig($).catch(() => DEFAULTS)
    // 寫入排成一條鏈，不 await，串流不等它。
    let queue: Promise<unknown> = Promise.resolve()
    const push = (fn: (t: Turn) => void) => { queue = queue.then(() => mut($, fn)).catch(() => {}) }

    type Open = { index: number; kind: 'thinking' | 'text' | 'tool'; start: number; json: string; id?: string; name?: string; param: string }
    let open: Open | undefined
    let lastPush = 0
    // 這一步是否已經有區塊開始過。第一個區塊是思考時，從請求送出就算起：
    // 送出到第一個片段之間，遠端是在讀進整段對話（約 1.5 秒）再開始思考，
    // 而思考內容在 updates 顯示模式下常常最後才送來，從片段量會嚴重偏短。
    let hadBlock = false
    const stepStart = Date.now()

    const close = (now: number) => {
      const o = open
      open = undefined
      if (!o) return
      if (o.kind === 'thinking') {
        const ms = now - o.start
        if (ms >= cfg.thinkMinSec * 1000) {
          push(t => {
            t.hist.push({ kind: 'think', ms, at: o.start })
            t.counts.think += 1
          })
        }
      } else if (o.kind === 'text') {
        const ms = now - o.start, chars = o.json.length
        if (chars > 0) push(t => { t.hist.push({ kind: 'reply', ms, chars, at: o.start }) })
      } else if (o.kind === 'tool' && o.id !== undefined) {
        genMs.set(o.id, now - o.start)
      }
    }

    const begin = (o: Open) => {
      close(o.start)
      open = o
      lastPush = o.start
      push(t => {
        t.live = { phase: o.kind, since: o.start, chars: 0, id: o.id, name: o.name }
        t.lastEventAt = o.start
      })
    }

    // 第一個區塊不是思考（直接寫文字或呼叫工具）時，請求送出到它之間
    // 那段「思考中」沒有區塊可以收尾，進行中那一列會憑空消失。
    // 把這段也記成一筆思考，消失的那一列就有紀錄頂上，列數不會忽多忽少。
    const recordPreamble = (now: number) => {
      const ms = now - stepStart
      if (ms < cfg.thinkMinSec * 1000) return
      push(t => {
        t.hist.push({ kind: 'think', ms, at: stepStart })
        t.counts.think += 1
      })
    }

    const see = (c: any) => {
      const now = Date.now()
      if (!hadBlock && (c.kind === 'text' || c.kind === 'tool')) recordPreamble(now)
      if (c.kind === 'thinking' || c.kind === 'text') {
        if (!open || open.index !== c.index || open.kind !== c.kind) {
          const start = c.kind === 'thinking' && !hadBlock ? stepStart : now
          hadBlock = true
          begin({ index: c.index, kind: c.kind, start, json: '', param: '' })
        }
        // 文字的內容累積在 json，只用來數字數。
        if (c.kind === 'text' && open) {
          open.json += c.text ?? ''
          if (now - lastPush >= STREAM_THROTTLE_MS) {
            lastPush = now
            const chars = open.json.length
            push(t => { if (t.live?.phase === 'text') t.live.chars = chars })
          }
        }
      } else if (c.kind === 'tool') {
        hadBlock = true
        begin({ index: c.index, kind: 'tool', start: now, json: '', id: c.id, name: c.name, param: '' })
      } else if (c.kind === 'input' && open && open.index === c.index && open.kind === 'tool') {
        open.json += c.json
        const p = streamParam(open.name ?? '', open.json)
        const isNewParam = p !== open.param
        open.param = p
        if (isNewParam || now - lastPush >= STREAM_THROTTLE_MS) {
          lastPush = now
          const chars = open.json.length
          // JSON 裡的換行是跳脫過的 \n，數它就是內容目前的行數。
          const lines = DIFF_TOOLS.includes(open.name ?? '') ? (open.json.match(/\\n/g)?.length ?? 0) + 1 : undefined
          push(t => {
            if (t.live?.phase === 'tool') { t.live.param = p; t.live.chars = chars; t.live.lines = lines }
          })
        }
      } else if (c.kind === 'stop') {
        close(now)
        push(t => { t.live = null; t.lastEventAt = now })
      }
    }

    push(t => { t.live = { phase: 'request', since: stepStart, chars: 0 }; t.lastEventAt = stepStart })

    // 手動迭代而非 yield*：每一段經過時看一眼，同時拿到最後的回傳值。
    const it = next(e)[Symbol.asyncIterator]()
    let isDone = false
    try {
      while (true) {
        const r = await it.next()
        if (r.done) {
          isDone = true
          try { close(Date.now()); push(t => { t.live = null }) } catch {}
          return r.value
        }
        try { see(r.value) } catch {}
        yield r.value
      }
    } finally {
      // 被中斷（esc）時也要把底下的串流收掉。
      if (!isDone) {
        await it.return?.(undefined as any)
        try { close(Date.now()); push(t => { t.live = null }) } catch {}
      }
    }
  })

  // ---- 工具：進出之間就是執行時間，結果帶成敗 ----
  on('tool.call', async ($, e, next) => {
    // 子代理的工具不進主線的累計與紀錄，只更新它自己那一列「正在做什麼」。
    if (e.agentId !== undefined) {
      const aid = e.agentId
      const sname = String(e.tool)
      const sparam = mainParam(sname, e as unknown as Record<string, unknown>)
      const sstart = Date.now()
      await mut($, t => {
        const a = t.agents.find(x => x.id === aid)
        if (a) { a.calls += 1; a.cur = { name: sname, param: sparam, start: sstart }; a.lastEventAt = sstart }
      }).catch(() => {})
      const sr = await next(e)
      await mut($, t => {
        const a = t.agents.find(x => x.id === aid)
        if (a) { a.cur = null; a.lastEventAt = Date.now() }
      }).catch(() => {})
      return sr
    }

    const name = String(e.tool)
    const id = e.tool_use_id
    const args = e as unknown as Record<string, unknown>
    const param = mainParam(name, args)
    const start = Date.now()
    const gen = genMs.get(id) ?? 0
    genMs.delete(id)

    try {
      const cfg = await loadConfig($)
      await mut($, t => {
        if (name.startsWith('mcp__')) {
          const server = name.split('__')[1] ?? name
          if (!excluded(server, cfg.ex.mcp)) t.counts.mcp.push(server)
        } else if (name === 'Skill') {
          const s = typeof args.skill === 'string' ? args.skill : '?'
          if (!excluded(s, cfg.ex.skill)) t.counts.skill.push(s)
        } else if (name === 'Agent' || name === 'Task') {
          const a = typeof args.subagent_type === 'string' ? args.subagent_type : 'general-purpose'
          if (!excluded(a, cfg.ex.agent)) t.counts.agent.push(a)
        } else if (!excluded(name, cfg.ex.tool)) {
          t.counts.builtin.push(name)
        }
        t.live = null
        t.running.push({ id, name, param, attr: t.attr, start, genMs: gen })
        t.lastEventAt = start
      })
    } catch {}

    const r = await next(e)

    try {
      const end = Date.now()
      const isError = r.isError === true || r.deny !== undefined
      const diff = isError ? undefined : diffOf(name, r.result)
      await mut($, t => {
        const i = t.running.findIndex(x => x.id === id)
        const run = i >= 0 ? t.running.splice(i, 1)[0] : undefined
        t.agents = t.agents.filter(a => a.parentId !== id)
        const item: HistItem = {
          kind: 'tool', name, param, attr: run?.attr ?? t.attr, isError,
          ms: end - start, genMs: gen, at: start - gen, ...diff,
        }
        t.hist.push(item)
        t.lastEventAt = end
      })
    } catch {}
    return r
  })

  // ---- 子代理：啟動時記下它的 id，之後它自己的 tool.call 才對得上 ----
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    try {
      const aid = r.agentId
      if (aid !== undefined) {
        const now = Date.now()
        await mut($, t => {
          // 只追主線直接派出的子代理（主線那次 Agent 呼叫在 running 裡）。
          if (!t.running.some(x => x.id === e.tool_use_id)) return
          t.agents.push({ id: aid, parentId: e.tool_use_id, type: e.subagentType, desc: e.description,
                          calls: 0, cur: null, lastEventAt: now })
        })
      }
    } catch {}
    return r
  })

  // ---- 權限對話框跳出：把對應的工具標成「等你核准」 ----
  // 這個事件沒有 tool_use_id，以工具名對回主線還在跑、尚未標記的那一筆。
  // 核准之後的事件抓不到，所以標記會一直留到這個工具跑完為止。
  on('classic.PermissionRequest', async ($, e, next) => {
    try {
      const now = Date.now()
      await mut($, t => {
        const r = t.running.find(x => x.name === e.tool_name && x.waitingSince === undefined)
        if (r) r.waitingSince = now
      })
    } catch {}
    return next(e)
  })

  // ---- settings 裡的 hook ----
  // hook 必須寫成函式字面值（validate 的規定），共用的部分放在 countHook。
  on('classic.UserPromptSubmit', async ($, e, next) => { await countHook($, 'UserPromptSubmit'); return onPromptBlock($, await next(e)) })
  on('classic.UserPromptExpansion', async ($, e, next) => onPromptBlock($, await next(e)))
  on('classic.PreToolUse', async ($, e, next) => { await countHook($, 'PreToolUse', String(e.tool)); return next(e) })
  on('classic.PostToolUse', async ($, e, next) => { await countHook($, 'PostToolUse', e.tool_name); return next(e) })
  on('classic.Stop', async ($, e, next) => { await countHook($, 'Stop'); return next(e) })
  on('classic.Notification', async ($, e, next) => { await countHook($, 'Notification'); return next(e) })

  // ---- 藏起每輪結尾的「✻ Cooked for 49s」 ----
  // 這一輪做了什麼、花多久，狀態列已經有了，那一行只是佔版面。
  // 兩種情況照舊顯示：ctrl+o 的完整紀錄，以及它在提示「還在等背景代理」時。
  on('ui.render', { component: 'TurnDuration' }, async ($, e, next) => {
    if (e.props.isExpanded === true || e.props.waitingFor !== undefined) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box display="none" />
  })

}
