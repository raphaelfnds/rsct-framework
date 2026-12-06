export type CmdReading = { bash: string } | { deny: string }
export type CmdQuote = 'switch' | 'none' | 'both'

export interface CmdCommandText {
  afterSwitch: string[] | null
  plain: string[] | null
  bodiesAreCommands: boolean
}

type CmdWord = { v: string; dyn: boolean; q: boolean }
type Tok =
  | ({ t: 'w' } & CmdWord)
  | { t: 'op'; v: string }
  | { t: 'redir'; v: string; target: boolean }
type Redir = { op: string; target: CmdWord | null }
type CmdCommand = { words: CmdWord[]; redirs: Redir[]; piped: boolean; openedBy: string | null }
type Lines = { lines: string[] } | { deny: string }

const SWITCH = /^\/\/?(?:[^/]*\/\/?)*?([ckr])(.*)$/is
const UNREADABLE = ''
const VALUE = '$RSCT_CMD_VALUE'
const PERCENT_SPAN = /%[^%\r\n]+%/g
const BANG_SPAN = /![^!\r\n]+!/g
const IF_KEYWORDS = new Set(['exist', 'defined', 'errorlevel', 'cmdextversion'])
const IF_OPERATORS = new Set(['equ', 'neq', 'lss', 'leq', 'gtr', 'geq'])
const START_VALUE_SWITCHES = new Set(['/node', '/affinity'])
const FOLDER_UNKNOWN = `cd -- ${VALUE}`

export const DENY_CMD_IF =
  "cmd's `if` condition could not be read, so the command it runs could not be judged and was refused — write the command plainly, without `if`"
export const DENY_CMD_FOR_F =
  '`for /f` runs the command in its parentheses and reads its output; the guard does not read that command, so it was refused — run the command plainly'

export function cmdCommandText(args: string[]): CmdCommandText {
  let switchAt = -1
  let letter = ''
  let rest = ''
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (!a.startsWith('/')) continue
    const m = SWITCH.exec(a)
    if (m) {
      switchAt = k
      letter = m[1]!.toLowerCase()
      rest = m[2]!
      break
    }
  }
  const afterSwitch = switchAt === -1 ? null : [...(rest.length > 0 ? [rest] : []), ...args.slice(switchAt + 1)]
  const firstPlain = args.findIndex((a) => !a.startsWith('/'))
  const plain = firstPlain !== -1 && (switchAt === -1 || firstPlain < switchAt) ? args.slice(firstPlain) : null
  return { afterSwitch, plain, bodiesAreCommands: switchAt === -1 || letter === 'k' }
}

export function cmdLines(words: string[]): string[] {
  const plain = words.join(' ')
  const quoted = words.map((w) => (w.length === 0 || /[\s"]/.test(w) ? `"${w}"` : w)).join(' ')
  return plain === quoted ? [plain] : [plain, quoted]
}

export function cmdReadings(text: string, quote: CmdQuote): CmdReading[] {
  const trimmed = text.replace(/^[ \t]+/, '')
  const quoteVariants = [trimmed]
  if (quote !== 'none' && trimmed.startsWith('"')) {
    const last = trimmed.lastIndexOf('"')
    const stripped = last > 0 ? trimmed.slice(1, last) + trimmed.slice(last + 1) : trimmed.slice(1)
    const inner = last > 0 ? trimmed.slice(1, last) : ''
    const keeps = quote === 'both' || (last > 0 && !inner.includes('"') && !/[&<>()@^|]/.test(inner) && /\s/.test(inner))
    quoteVariants.splice(0, 1, ...(keeps ? [trimmed, stripped] : [stripped]))
  }
  const variants = new Set<string>()
  for (const q of quoteVariants) {
    variants.add(q)
    variants.add(q.replace(PERCENT_SPAN, UNREADABLE).replace(BANG_SPAN, UNREADABLE))
  }
  const out: CmdReading[] = []
  const seen = new Set<string>()
  for (const v of variants) {
    for (const loose of [false, true]) {
      const r = translate(commandsOf(tokenize(v, loose)), loose)
      const key = 'deny' in r ? `deny:${r.deny}` : r.lines.join('\n')
      if (seen.has(key)) continue
      seen.add(key)
      if ('deny' in r) out.push({ deny: r.deny })
      else if (r.lines.length > 0) out.push({ bash: r.lines.join('\n') })
    }
  }
  return out
}

function isSpace(c: string, loose: boolean): boolean {
  return c === ' ' || c === '\t' || c === '\r' || c === '\v' || c === '\f' || (loose && c === ' ')
}

function tokenize(text: string, loose: boolean): Tok[] {
  const toks: Tok[] = []
  let cur: CmdWord | null = null
  let inQuote = false
  const flush = (): void => {
    if (cur !== null) toks.push({ t: 'w', ...cur })
    cur = null
  }
  const add = (ch: string): void => {
    cur ??= { v: '', dyn: false, q: false }
    if (ch === UNREADABLE) cur.dyn = true
    cur.v += ch
  }
  const operator = (v: string): void => {
    flush()
    toks.push({ t: 'op', v })
    if (loose) inQuote = false
  }
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const active = loose || !inQuote
    if (c === '"') {
      cur ??= { v: '', dyn: false, q: false }
      cur.q = true
      inQuote = !inQuote
      i++
      continue
    }
    if (c === '^' && active) {
      const next = text[i + 1]
      if (next === undefined) i++
      else if (loose && isSpace(next, loose)) i++
      else if (next === '\n') i += 2
      else if (next === '\r' && text[i + 2] === '\n') i += 3
      else {
        add(next)
        i += 2
      }
      continue
    }
    if (active && (c === '&' || c === '|')) {
      if (text[i + 1] === c) {
        operator(c + c)
        i += 2
      } else {
        operator(c)
        i++
      }
      continue
    }
    if (active && (c === '(' || c === ')' || c === '\n')) {
      operator(c)
      i++
      continue
    }
    if (active && (c === '<' || c === '>')) {
      const fd = cur as CmdWord | null
      if (fd !== null && !fd.q && !fd.dyn && /^\d$/.test(fd.v) && text[i - 1] === fd.v) cur = null
      else flush()
      let op = c
      i++
      if (c === '>' && text[i] === '>') {
        op = '>>'
        i++
      }
      if (text[i] === '&') {
        i++
        while (i < text.length && /\d/.test(text[i]!)) i++
        toks.push({ t: 'redir', v: op + '&', target: false })
        continue
      }
      toks.push({ t: 'redir', v: op, target: true })
      continue
    }
    if (!inQuote && isSpace(c, loose)) {
      flush()
      i++
      continue
    }
    add(c)
    i++
  }
  flush()
  return toks
}

function commandsOf(toks: Tok[]): CmdCommand[] {
  const commands: CmdCommand[] = []
  let current: CmdCommand = { words: [], redirs: [], piped: false, openedBy: null }
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!
    if (t.t === 'w') {
      current.words.push({ v: t.v, dyn: t.dyn, q: t.q })
      continue
    }
    if (t.t === 'redir') {
      const next = toks[k + 1]
      if (t.target && next !== undefined && next.t === 'w') {
        current.redirs.push({ op: t.v, target: { v: next.v, dyn: next.dyn, q: next.q } })
        k++
      } else if (!t.target) current.redirs.push({ op: t.v, target: null })
      continue
    }
    commands.push(current)
    current = { words: [], redirs: [], piped: t.v === '|', openedBy: t.v }
  }
  commands.push(current)
  return commands
}

function quote(w: CmdWord): string {
  return w.dyn ? VALUE : "'" + w.v.replace(/'/g, "'\\''") + "'"
}

function normalizeHead(words: CmdWord[]): CmdWord[] {
  const out = [...words]
  while (out.length > 0) {
    const head = out[0]!
    if (head.dyn || head.q) return out
    const stripped = head.v.replace(/^[@,;=]+/, '')
    if (stripped.length === 0) {
      out.shift()
      continue
    }
    const cut = stripped.search(/[,;=]/)
    if (cut === -1) out[0] = { ...head, v: stripped }
    else {
      const rest = stripped.slice(cut).replace(/^[,;=]+/, '')
      out.splice(0, 1, { ...head, v: stripped.slice(0, cut) }, ...(rest.length > 0 ? [{ v: rest, dyn: false, q: false }] : []))
    }
    return out
  }
  return out
}

function lower(w: CmdWord | undefined): string | null {
  return w === undefined || w.dyn ? null : w.v.toLowerCase()
}

function ifCommandStart(words: CmdWord[]): number | null {
  let i = 1
  if (lower(words[i]) === '/i') i++
  if (lower(words[i]) === 'not') i++
  const first = words[i]
  if (first === undefined) return null
  const kw = lower(first)
  if (kw !== null && IF_KEYWORDS.has(kw)) return words[i + 1] === undefined ? null : i + 2
  if (first.v.includes('==')) {
    if (first.v.endsWith('==') && first.v.indexOf('==') === first.v.length - 2) return words[i + 1] === undefined ? null : i + 2
    return i + 1
  }
  const second = words[i + 1]
  if (second === undefined) return null
  if (second.v.startsWith('==')) {
    if (second.v === '==') return words[i + 2] === undefined ? null : i + 3
    return i + 2
  }
  const op = lower(second)
  if (op !== null && IF_OPERATORS.has(op)) return words[i + 2] === undefined ? null : i + 3
  return null
}

function redirText(redirs: Redir[]): string {
  return redirs
    .filter((r) => r.target !== null)
    .map((r) => ` ${r.op} ${quote(r.target!)}`)
    .join('')
}

function folderLine(name: string, words: CmdWord[]): string[] {
  if (name === 'popd') return ['popd']
  const args = words.slice(1)
  if (name === 'pushd') {
    if (args.length === 0) return []
    if (args.length > 1 || args[0]!.dyn) return [FOLDER_UNKNOWN]
    const t = args[0]!.v
    if (/^[a-z]:(?![\\/])/i.test(t)) return [FOLDER_UNKNOWN]
    return [`pushd -- ${quote(args[0]!)}`]
  }
  const targets = args.filter((w) => w.dyn || !/^\/d$/i.test(w.v))
  const withD = targets.length !== args.length
  if (targets.length === 0) return []
  if (targets.length > 1 || targets[0]!.dyn) return [FOLDER_UNKNOWN]
  const t = targets[0]!.v
  if (/^(\\\\|\/\/)/.test(t)) return [FOLDER_UNKNOWN]
  if (/^[a-z]:/i.test(t) && (!withD || !/^[a-z]:[\\/]/i.test(t))) return [FOLDER_UNKNOWN]
  return [`cd -- ${quote(targets[0]!)}`]
}

function startLines(words: CmdWord[], redirs: Redir[], loose: boolean, depth: number): Lines {
  const starts = words[1]?.q === true ? [2, 1] : [1]
  const lines: string[] = []
  for (const from of starts) {
    let k = from
    let folder: CmdWord | null = null
    while (k < words.length) {
      const sw = lower(words[k])
      if (sw === null || words[k]!.q || !sw.startsWith('/')) break
      if (sw === '/d') {
        folder = words[k + 1] ?? null
        k += 2
      } else if (sw.startsWith('/d') && sw.length > 2) {
        folder = { v: words[k]!.v.slice(2), dyn: false, q: false }
        k++
      } else if (START_VALUE_SWITCHES.has(sw)) k += 2
      else k++
    }
    const inner = commandLines(normalizeHead(words.slice(k)), redirs, loose, depth + 1)
    if ('deny' in inner) return inner
    for (const line of inner.lines) {
      if (folder === null) lines.push(line)
      else lines.push(`( ${folder.dyn ? FOLDER_UNKNOWN : `cd -- ${quote(folder)}`} && ${line} )`)
    }
  }
  return { lines }
}

function commandLines(words: CmdWord[], redirs: Redir[], loose: boolean, depth = 0): Lines {
  let w = normalizeHead(words)
  for (;;) {
    if (w.length === 0) return { lines: redirs.some((r) => r.target !== null) ? [`':'${redirText(redirs)}`] : [] }
    const name = lower(w[0])
    if (name === 'call' || name === 'do') {
      w = normalizeHead(w.slice(1))
      continue
    }
    if (name === 'if') {
      const at = ifCommandStart(w)
      if (at === null) return loose ? { lines: [] } : { deny: DENY_CMD_IF }
      w = normalizeHead(w.slice(at))
      continue
    }
    if (name === 'for') return { lines: [] }
    if (name === 'start' && depth < 8) return startLines(w, redirs, loose, depth)
    if (name === 'cd' || name === 'chdir' || name === 'pushd' || name === 'popd') return { lines: folderLine(name, w) }
    if (name !== null && /^(cd|chdir|pushd)./.test(name) && (w[0]!.q || /^(cd|chdir|pushd)[^a-z0-9]/.test(name))) return { lines: [FOLDER_UNKNOWN] }
    if (name !== null && /^[a-z]:$/.test(name)) return { lines: [FOLDER_UNKNOWN] }
    return { lines: [w.map(quote).join(' ') + redirText(redirs)] }
  }
}

function forReadsCommand(commands: CmdCommand[], k: number): boolean {
  const c = commands[k]!
  const head = normalizeHead(c.words)
  if (lower(head[0]) !== 'for') return false
  if (!head.some((w) => lower(w) === '/f')) return false
  const set = commands[k + 1]
  if (set === undefined || set.openedBy !== '(') return false
  const first = set.words[0]
  return first !== undefined && !first.dyn && /^['`]/.test(first.v)
}

function translate(commands: CmdCommand[], loose: boolean): Lines {
  const lines: string[] = []
  for (let k = 0; k < commands.length; k++) {
    const c = commands[k]!
    if (forReadsCommand(commands, k)) return { deny: DENY_CMD_FOR_F }
    const r = commandLines(c.words, c.redirs, loose)
    if ('deny' in r) return r
    if (r.lines.length === 0) continue
    if (c.piped) {
      const [first, ...more] = r.lines
      if (lines.length > 0) lines[lines.length - 1] += ` | ${first}`
      else lines.push(`':' | ${first}`)
      lines.push(...more)
    } else lines.push(...r.lines)
  }
  return { lines }
}

export function splitWindowsCommandLine(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let inWord = false
  let inQuote = false
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === '\\') {
      let n = 0
      while (text[i] === '\\') {
        n++
        i++
      }
      if (text[i] === '"') {
        cur += '\\'.repeat(Math.floor(n / 2))
        inWord = true
        if (n % 2 === 1) {
          cur += '"'
          i++
        }
      } else {
        cur += '\\'.repeat(n)
        inWord = true
      }
      continue
    }
    if (c === '"') {
      inQuote = !inQuote
      inWord = true
      i++
      continue
    }
    if (!inQuote && (c === ' ' || c === '\t' || c === '\n' || c === '\r')) {
      if (inWord) out.push(cur)
      cur = ''
      inWord = false
      i++
      continue
    }
    cur += c
    inWord = true
    i++
  }
  if (inWord) out.push(cur)
  return out
}
