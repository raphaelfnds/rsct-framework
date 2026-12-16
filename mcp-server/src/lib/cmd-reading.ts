import { MAX_BUILTIN_WORDS, PUSHD_UNKNOWN, STRICT_PREFIX, hostFolder, quoteVariants, rootedLine, slashCut, spendLines, strictReadings, type CmdSpend, type RootedFolders } from './cmd-strict.js'

export type CmdReading = { bash: string } | { deny: string }
export type CmdSource = 'switch' | 'stdin' | 'script' | 'uncertain'

export interface CmdCommandText {
  afterSwitch: string[] | null
  innerSwitch: string[] | null
  plain: string[] | null
  bodiesAreCommands: boolean
}

type CmdWord = { v: string; raw: string; dyn: boolean; q: boolean }
type Tok =
  | ({ t: 'w' } & CmdWord)
  | { t: 'op'; v: string }
  | { t: 'redir'; v: string; target: boolean }
type Redir = { op: string; target: CmdWord | null }
type CmdCommand = { words: CmdWord[]; redirs: Redir[]; piped: boolean; openedBy: string | null }
type Lines = { lines: string[] } | { deny: string }

const SWITCH = /^\/(?:[^/]*\/)*?([ckr])(.*)$/is
const UNREADABLE = '\ue000'
const VALUE = '$RSCT_CMD_VALUE'
const PERCENT_SPAN = /%[^%\r\n]+%/g
const BANG_SPAN = /![^!\r\n]+!/g
const FOLDER_UNKNOWN = `cd -- ${VALUE}`
const FOLDER_NAMES = /^(cd|chdir|pushd|popd)$/i
const FOLDER_GLUED = /^(cd|chdir|pushd|popd)[^a-z0-9]/i
const RUNNERS = new Set(['if', 'else', 'call', 'start', 'do', 'for'])
const BLOCK_OPENERS = new Set(['if', 'else', 'do'])
const GLUED = /^(for|if|else|call|start|do)(?=[/+[\]().:\\"])/i
const FOR_START = /(?:^|[\s&|()@])for\s/gi
const FOR_IN = /%%?(\S)\s+in\s*\(/iy
const MAX_VARIANTS = 128
const IF_OPERATORS = new Set(['equ', 'neq', 'lss', 'leq', 'gtr', 'geq'])
export const START_VALUE_SWITCHES = new Set(['/d', '/node', '/affinity', '/machine'])
const MAX_FOR_HEADERS = 4
const MAX_FOR_ITEMS = 8
const MAX_CARET_PASSES = 32

export const DENY_CMD_FOR_F =
  '`for /f` runs the command in its parentheses and reads its output; the guard does not read that command, so it was refused — run the command plainly'
const DENY_LONG = `${STRICT_PREFIX} (an \`if\`, \`else\`, \`call\`, \`start\`, \`do\` or \`for\` line longer than ${MAX_BUILTIN_WORDS} words), so the command was refused — write the command plainly, without it`
export const DENY_SLOW = 'the guard could not finish judging this command in time, so it was refused. Split it into shorter commands'
const DENY_MANY = `${STRICT_PREFIX} (too many ways to read it), so the command was refused — write the command plainly`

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
  let innerSwitch: string[] | null = null
  for (let k = 0; k < (switchAt === -1 ? args.length : switchAt); k++) {
    const a = args[k]!
    const at = a.indexOf('/')
    const m = at > 0 ? SWITCH.exec(a.slice(at)) : null
    if (m) {
      innerSwitch = [...(m[2]!.length > 0 ? [m[2]!] : []), ...args.slice(k + 1)]
      break
    }
  }
  const firstPlain = args.findIndex((a) => !a.startsWith('/'))
  const plain = firstPlain !== -1 && (switchAt === -1 || firstPlain < switchAt) ? args.slice(firstPlain) : null
  return { afterSwitch, innerSwitch, plain, bodiesAreCommands: switchAt === -1 || letter === 'k' }
}

export function cmdLines(words: string[]): string[] {
  const plain = words.join(' ')
  const quoted = words.map((w) => (w.length === 0 || /[\s"]/.test(w) ? `"${w}"` : w)).join(' ')
  return plain === quoted ? [plain] : [plain, quoted]
}

export function cmdReadings(text: string, source: CmdSource, expired: () => boolean = () => false, spend: CmdSpend = () => null): CmdReading[] {
  const out = readingsOf(text, source, expired, spend)
  if (!text.includes('\r') || out.some((r) => 'deny' in r)) return out
  return [...out, ...readingsOf(text.replace(/\r/g, ''), source, expired, spend)]
}

function readingsOf(text: string, source: CmdSource, expired: () => boolean, spend: CmdSpend): CmdReading[] {
  if (source === 'switch') return strictReadings(text, 'switch', spend)
  if (source === 'stdin') return strictReadings(text, 'none', spend)
  if (source === 'script') return strictReadings(text, 'both', spend)
  return imitationReadings(text, expired, spend)
}

function imitationReadings(text: string, expired: () => boolean, spend: CmdSpend): CmdReading[] {
  const variants = textVariants(text, spend)
  if (variants === null) return [{ deny: DENY_MANY }]
  if ('deny' in variants) return [variants]
  const out: CmdReading[] = []
  const seen = new Set<string>()
  for (const v of variants) {
    const modes: Array<[boolean, boolean]> = /[()]/.test(v) ? [[false, true], [true, true], [false, false]] : [[false, true], [true, true]]
    for (const [loose, split] of modes) {
      if (expired()) return [{ deny: DENY_SLOW }]
      const over = spend(Buffer.byteLength(v, 'utf8'), 'read')
      if (over !== null) return [{ deny: over }]
      const commands = commandsOf(tokenize(v, loose, split))
      const real = !loose && (!split || modes.length === 2)
      const rooted = { unknown: false, seen: false }
      const first = translate(commands, real, rooted, spend)
      for (const r of rooted.seen ? [first, translate(commands, real, { unknown: true, seen: false }, spend)] : [first]) {
        const key = 'deny' in r ? `deny:${r.deny}` : r.lines.join('\n')
        if (seen.has(key)) continue
        seen.add(key)
        if ('deny' in r) out.push({ deny: r.deny })
        else if (r.lines.length > 0) out.push({ bash: key })
      }
    }
  }
  return out
}

function textVariants(text: string, spend: CmdSpend): string[] | { deny: string } | null {
  let set = new Set(quoteVariants(text, 'both'))
  const steps: Array<(t: string) => string[] | { deny: string } | null> = [(t) => forVariants(t, spend), caretVariants, percentVariants, (t) => [t, t.replace(BANG_SPAN, UNREADABLE)]]
  for (const step of steps) {
    const next = new Set<string>()
    for (const t of set) {
      const xs = step(t)
      if (xs === null || !Array.isArray(xs)) return xs
      for (const x of xs) next.add(x)
    }
    if (next.size > MAX_VARIANTS) return null
    set = next
  }
  return [...set]
}

function forHeaders(text: string): Array<{ end: number; name: string; set: string }> {
  const sets: Array<{ at: number; name: string; open: number; close: number }> = []
  let close = -1
  for (let p = text.indexOf('%'); p !== -1; p = text.indexOf('%', p + 1)) {
    FOR_IN.lastIndex = p
    const m = FOR_IN.exec(text)
    if (m === null) continue
    const open = p + m[0].length
    if (close < open) close = text.indexOf(')', open)
    if (close === -1) break
    sets.push({ at: p, name: m[1]!, open, close })
  }
  const out: Array<{ end: number; name: string; set: string }> = []
  let k = 0
  let newline = -2
  FOR_START.lastIndex = 0
  while (out.length <= MAX_FOR_HEADERS) {
    const start = FOR_START.exec(text)
    if (start === null) break
    const from = start.index + start[0].length
    while (k < sets.length && sets[k]!.at < from) k++
    if (newline !== -1 && newline < from) newline = text.indexOf('\n', from)
    const set = sets[k]
    if (set !== undefined && (newline === -1 || newline >= set.at)) {
      out.push({ end: set.close + 1, name: set.name, set: text.slice(set.open, set.close) })
      FOR_START.lastIndex = set.close + 1
    } else FOR_START.lastIndex = start.index + 1
  }
  return out
}

function forVariants(text: string, spend: CmdSpend): string[] | { deny: string } | null {
  const found = forHeaders(text)
  if (found.length > MAX_FOR_HEADERS) return null
  const headers = found.map((h) => {
    const name = h.name
    const letter = /[a-z]/i.test(name) ? `[${name.toLowerCase()}${name.toUpperCase()}]` : name.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
    return { end: h.end, ref: new RegExp(`%%?(?:~[a-zA-Z]*(?:\\$[^:%\\s]*:)?)?${letter}`, 'g'), items: forItems(h.set).slice(0, MAX_FOR_ITEMS) }
  })
  if (headers.length === 0) return [text]
  const sizes = new Map<string, number>()
  const bytesOf = (s: string): number => {
    let b = sizes.get(s)
    if (b === undefined) sizes.set(s, (b = Buffer.byteLength(s, 'utf8')))
    return b
  }
  const state: { over: string | null } = { over: null }
  const apply = (pick: (n: number) => string): string | null => {
    state.over = null
    let t = text
    for (let n = headers.length - 1; n >= 0 && state.over === null; n--) {
      const h = headers[n]!
      t = t.slice(0, h.end) + t.slice(h.end).replace(h.ref, (m) => {
        if (state.over !== null) return m
        const s = pick(n)
        const grows = bytesOf(s) - Buffer.byteLength(m, 'utf8')
        if (grows > 0) state.over = spend(grows, 'fill')
        return s
      })
    }
    return state.over === null ? t : null
  }
  const out = [text]
  const picks: Array<(n: number) => string> = [() => UNREADABLE]
  headers.forEach((h, n) => {
    for (const item of h.items) picks.push((k) => (k === n ? item : UNREADABLE))
  })
  for (const pick of picks) {
    const t = apply(pick)
    if (t === null) return { deny: state.over! }
    out.push(t)
  }
  return out
}

function forItems(set: string): string[] {
  const items: string[] = []
  let cur = ''
  let inQ = false
  for (const ch of set + ' ') {
    if (ch === '"') inQ = !inQ
    if (!inQ && /[\s,;=]/.test(ch)) {
      if (cur.length > 0) items.push(cur.replace(/"/g, ''))
      cur = ''
      continue
    }
    cur += ch
  }
  return items
}

function caretVariants(text: string): string[] | null {
  if (!text.includes('^')) return [text]
  const passes = (text.match(/\|/g) ?? []).length + (text.includes('!') ? 1 : 0)
  const out = [text]
  let t = text
  for (let n = 0; n < passes; n++) {
    const next = caretPass(t)
    if (next === t) break
    if (n === MAX_CARET_PASSES) return null
    t = next
    out.push(t)
  }
  return out
}

function caretPass(text: string): string {
  let out = ''
  let inQ = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '"') inQ = !inQ
    if (c === '^' && !inQ) {
      if (i + 1 < text.length) out += text[++i]!
      continue
    }
    out += c
  }
  return out
}

function percentVariants(text: string): string[] {
  const first = text.indexOf('%')
  if (first === -1) return [text]
  const shifted = text.slice(first + 1).replace(PERCENT_SPAN, (span) => (/[&|<>()]/.test(span) ? span : UNREADABLE))
  return [text, text.replace(PERCENT_SPAN, UNREADABLE), text.slice(0, first + 1) + shifted]
}

function isSpace(c: string, loose: boolean): boolean {
  return c === ' ' || c === '\t' || c === '\r' || c === '\v' || c === '\f' || (loose && c === '\u00a0')
}

function tokenize(text: string, loose: boolean, split: boolean): Tok[] {
  const toks: Tok[] = []
  let cur: CmdWord | null = null
  let inQuote = false
  let depth = 0
  let atCommand = true
  const word = (): CmdWord => (cur ??= { v: '', raw: '', dyn: false, q: false })
  const flush = (): void => {
    if (cur !== null) toks.push({ t: 'w', ...cur })
    cur = null
  }
  const add = (ch: string): void => {
    const w = word()
    if (ch === UNREADABLE) w.dyn = true
    w.v += ch
    w.raw += ch
    atCommand = false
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
      const w = word()
      w.q = true
      w.raw += '"'
      inQuote = !inQuote
      atCommand = false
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
      atCommand = true
      continue
    }
    if (active && c === '\n') {
      operator(c)
      atCommand = true
      i++
      continue
    }
    if (active && c === '(' && (split || (atCommand && cur === null))) {
      operator(c)
      depth++
      atCommand = true
      i++
      continue
    }
    if (active && c === ')' && (split || depth > 0)) {
      operator(c)
      depth = Math.max(0, depth - 1)
      atCommand = false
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
      current.words.push({ v: t.v, raw: t.raw, dyn: t.dyn, q: t.q })
      continue
    }
    if (t.t === 'redir') {
      const next = toks[k + 1]
      if (t.target && next !== undefined && next.t === 'w') {
        current.redirs.push({ op: t.v, target: { v: next.v, raw: next.raw, dyn: next.dyn, q: next.q } })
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

function q(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

function quote(w: CmdWord): string {
  return w.dyn ? VALUE : q(w.v)
}

function program(w: CmdWord, real: boolean): string {
  return w.dyn && !real ? `"${VALUE}"` : quote(w)
}

function piece(w: CmdWord, from: number, to?: number): CmdWord {
  const raw = w.raw.slice(from, to)
  return { v: w.v.slice(from, to), raw, dyn: raw.includes(UNREADABLE), q: raw.includes('"') }
}

function normalizeHead(words: CmdWord[]): CmdWord[] {
  let first = 0
  while (first < words.length && /^[@,;=]*$/.test(words[first]!.raw)) first++
  const out = words.slice(first)
  if (out.length === 0) return out
  const head = out[0]!
  const lead = /^[@,;=]+/.exec(head.raw)?.[0].length ?? 0
  const w = lead > 0 ? piece(head, lead) : head
  const quoteAt = w.raw.indexOf('"')
  const prefix = quoteAt === -1 ? w.raw : w.raw.slice(0, quoteAt)
  const cuts = [prefix.search(/[,;=]/), GLUED.exec(w.raw)?.[1]!.length ?? -1].filter((n) => n > 0)
  const at = cuts.length === 0 ? -1 : Math.min(...cuts)
  if (at === -1) out[0] = w
  else {
    const rest = piece(w, at).raw.replace(/^[,;=+[\]]+/, '')
    const tail = rest.length > 0 ? [piece(w, w.raw.length - rest.length)] : []
    out.splice(0, 1, piece(w, 0, at), ...tail)
  }
  return out
}

function splitDelims(w: CmdWord): CmdWord[] {
  const parts: CmdWord[] = []
  let start = 0
  let inQ = false
  for (let i = 0; i <= w.raw.length; i++) {
    const ch = w.raw[i]
    if (ch === '"') inQ = !inQ
    if (i === w.raw.length || (!inQ && (ch === ',' || ch === ';' || ch === '='))) {
      if (i > start) parts.push(start === 0 && i === w.raw.length ? w : { v: w.raw.slice(start, i).replace(/"/g, ''), raw: w.raw.slice(start, i), dyn: w.raw.slice(start, i).includes(UNREADABLE), q: w.raw.slice(start, i).includes('"') })
      start = i + 1
    }
  }
  return parts
}

function lower(w: CmdWord | undefined): string | null {
  return w === undefined || w.dyn ? null : w.v.toLowerCase()
}

function redirText(redirs: Redir[]): string {
  return redirs
    .filter((r) => r.target !== null)
    .map((r) => ` ${r.op} ${quote(r.target!)}`)
    .join('')
}

function folderLine(name: string, args: CmdWord[], rooted: RootedFolders): string[] {
  if (name === 'popd') return ['popd']
  if (name === 'pushd') {
    if (args.length === 0) return []
    if (args.length > 1 || args[0]!.dyn) return [FOLDER_UNKNOWN]
    const t = args[0]!.v
    const host = hostFolder(t)
    if (/^[a-z]:(?![\\/])/i.test(t) || /^(\\\\|\/\/)/.test(t) || host === null) return [FOLDER_UNKNOWN]
    return [rootedLine(`pushd -- ${q(host)}`, PUSHD_UNKNOWN, t, rooted)]
  }
  const targets = args.filter((w) => w.dyn || !/^\/d$/i.test(w.v))
  const withD = targets.length !== args.length
  if (targets.length === 0) return []
  if (targets.length > 1 || targets[0]!.dyn) return [FOLDER_UNKNOWN]
  const t = targets[0]!.v
  if (/^(\\\\|\/\/|\/d)/i.test(t)) return [FOLDER_UNKNOWN]
  if (!withD && /^[a-z]:[\\/]/i.test(t)) return [`${FOLDER_UNKNOWN} ${q(t)}`]
  if (/^[a-z]:/i.test(t) && (!withD || !/^[a-z]:[\\/]/i.test(t))) return [FOLDER_UNKNOWN]
  const host = hostFolder(t)
  return host === null ? [FOLDER_UNKNOWN] : [rootedLine(`cd -- ${q(host)}`, FOLDER_UNKNOWN, t, rooted)]
}

function changesFolder(name: string): boolean {
  return FOLDER_NAMES.test(name) || FOLDER_GLUED.test(name) || /^[a-z]:$/i.test(name)
}

function runtimeLine(words: CmdWord[], redir: string, real: boolean): string | null {
  if (!words.some((w) => w.raw.includes('"'))) return null
  const head = words[0]!
  const name = head.v.replace(/"/g, '')
  if (!head.dyn && changesFolder(name)) return FOLDER_UNKNOWN
  const args = splitWindowsCommandLine(words.slice(1).map((w) => w.raw).join(' '))
  return [head.dyn ? program(head, real) : q(name), ...args.map((a) => (a.includes(UNREADABLE) ? VALUE : q(a)))].join(' ') + redir
}

function plainLines(words: CmdWord[], redir: string, folderKnown: boolean, real: boolean, rooted: RootedFolders): string[] {
  if (words.length === 0) return []
  const head = words[0]!
  if (!head.dyn && FOLDER_NAMES.test(head.v)) return head.q || !folderKnown ? [FOLDER_UNKNOWN] : folderLine(head.v.toLowerCase(), words.slice(1), rooted)
  const glued = folderKnown && words.length === 1 ? /^(?:cd|chdir)(\.\.|\\)$/i.exec(head.raw) : null
  if (glued !== null) return [`${FOLDER_UNKNOWN} ${q(glued[1]!)}`]
  if (!head.dyn && (FOLDER_GLUED.test(head.raw) || /^[a-z]:$/i.test(head.v))) return [FOLDER_UNKNOWN]
  const rest = words.slice(1).map(quote)
  const lines = [[program(head, real), ...rest].join(' ') + redir]
  if (!head.dyn && !head.q) lines.push(...slashCut(head.v, rest, redir))
  const runtime = runtimeLine(words, redir, real)
  if (runtime !== null) lines.push(runtime)
  return lines
}

function isForF(w: CmdWord): boolean {
  return /^\/f/.test(lower(w) ?? '')
}

function commandLines(words: CmdWord[], redirs: Redir[], real: boolean, rooted: RootedFolders, spend: CmdSpend): Lines {
  const w = normalizeHead(words)
  const redir = redirText(redirs)
  if (w.length === 0) return { lines: redirs.some((r) => r.target !== null) ? [`':'${redir}`] : [] }
  const name = lower(w[0])
  if (name === null || !RUNNERS.has(name)) {
    const plain = plainLines(w, redir, true, real, rooted)
    const over = spendLines(plain, spend)
    return over === null ? { lines: plain } : { deny: over }
  }
  const rest = w.slice(1).flatMap(splitDelims)
  if (rest.length > MAX_BUILTIN_WORDS) return { deny: DENY_LONG }
  const conditional = name !== 'call' && name !== 'do' ? true : rest.some((x) => /^(if|else|start|for)$/.test(lower(x) ?? ''))
  const startFolder = (name === 'start' || rest.some((x) => lower(x) === 'start')) && rest.some((x) => /^\/d/.test(lower(x) ?? ''))
  if (name === 'for' && !rest.some((x) => lower(x) === 'do')) return { lines: [] }
  const starts = valueStarts(name, rest)
  const lines = new Set<string>()
  for (let k = 0; k < rest.length; k++) {
    if (rest[k]!.dyn && !starts.has(k)) continue
    const plain = plainLines(rest.slice(k), redir, !conditional && k === 0 && name === 'call', real, rooted)
    const over = spendLines(plain, spend)
    if (over !== null) return { deny: over }
    for (const l of plain) lines.add(startFolder ? `( ${FOLDER_UNKNOWN} && ${l} )` : l)
  }
  return { lines: [...lines] }
}

function valueStarts(name: string, rest: CmdWord[]): Set<number> {
  const out = new Set(firstCommand(name, rest))
  rest.forEach((w, j) => {
    const inner = lower(w)
    if (inner !== null && RUNNERS.has(inner)) for (const p of firstCommand(inner, rest.slice(j + 1))) out.add(j + 1 + p)
  })
  return out
}

function firstCommand(name: string, rest: CmdWord[]): number[] {
  if (name === 'for') {
    const at = rest.findIndex((x) => lower(x) === 'do')
    return at === -1 ? [] : [at + 1]
  }
  if (name === 'if') {
    let i = 0
    if (lower(rest[i]) === '/i') i++
    if (lower(rest[i]) === 'not') i++
    return [IF_OPERATORS.has(lower(rest[i + 1]) ?? '') ? i + 3 : i + 2]
  }
  if (name !== 'start') return [0]
  const out: number[] = []
  let k = 0
  while (k < rest.length && out.length < 2) {
    const sw = lower(rest[k])
    if (sw !== null && !rest[k]!.q && sw.startsWith('/')) {
      k += START_VALUE_SWITCHES.has(sw) ? 2 : 1
      continue
    }
    out.push(k)
    if (!rest[k]!.q) break
    k++
  }
  return out
}

function forReadsCommand(commands: CmdCommand[], k: number): boolean {
  const head = normalizeHead(commands[k]!.words).flatMap(splitDelims)
  const name = lower(head[0])
  if (name === null || !RUNNERS.has(name) || !head.some((x) => lower(x) === 'for') || !head.some(isForF)) return false
  const set = commands[k + 1]
  if (set === undefined || set.openedBy !== '(') return false
  const first = set.words.flatMap(splitDelims)[0]
  return first !== undefined && !first.dyn && /^['`]/.test(first.v)
}

function opensBlock(before: CmdCommand, closedBlock: boolean): boolean {
  let n = before.words.length
  while (n > 0 && /^[@,;=]+$/.test(before.words[n - 1]!.raw)) n--
  return opensAfter(before.words, before.openedBy, closedBlock) || (n < before.words.length && opensAfter(before.words.slice(0, n), before.openedBy, closedBlock))
}

function opensAfter(words: CmdWord[], openedBy: CmdCommand['openedBy'], closedBlock: boolean): boolean {
  if (words.length === 0) return openedBy !== ')' || closedBlock
  const head = normalizeHead(words)
  const name = lower(head[0])
  if (name === null || !BLOCK_OPENERS.has(name) || (name !== 'if' && openedBy !== ')')) return false
  const rest = head.slice(1).flatMap(splitDelims)
  return valueStarts(name, rest).has(rest.length)
}

function translate(commands: CmdCommand[], real: boolean, rooted: RootedFolders, spend: CmdSpend): Lines {
  const lines: string[] = []
  const blocks: boolean[] = []
  let open = 0
  let before = 0
  let closedBlock = true
  let opens: boolean | null = null
  for (let k = 0; k < commands.length; k++) {
    const c = commands[k]!
    if (forReadsCommand(commands, k)) return { deny: DENY_CMD_FOR_F }
    let block = false
    let closed = true
    if (c.openedBy === '(') {
      if (opens === null) opens = opensBlock(commands[before]!, closedBlock)
      block = opens
      if (block) open++
      blocks.push(block)
    } else if (c.openedBy === ')') {
      const popped = blocks.pop() ?? false
      if (popped) open--
      closed = popped || open > 0
    }
    const r = commandLines(c.words, c.redirs, real || block, rooted, spend)
    if (c.words.length > 0 || c.openedBy !== '(') {
      before = k
      closedBlock = closed
      opens = null
    }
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
