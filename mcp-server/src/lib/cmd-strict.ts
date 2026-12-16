import type { CmdReading } from './cmd-reading.js'

export type StrictQuote = 'switch' | 'none' | 'both'
export type RootedFolders = { unknown: boolean; seen: boolean }

const VALUE = '$RSCT_CMD_VALUE'
const FOLDER_UNKNOWN = `cd -- ${VALUE}`
export const PUSHD_UNKNOWN = `pushd -- ${VALUE}`
export const MAX_BUILTIN_WORDS = 64
export const STRICT_PREFIX = 'cmd would read this text by rules the guard does not model'

type W = { raw: string; v: string; q: boolean }
type Tok = { t: 'w'; w: W } | { t: 'op'; v: string } | { t: 'redir'; v: string; target: boolean }
type Cmd = { words: W[]; redirs: Array<{ op: string; target: W | null }>; piped: boolean }

const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u00a0\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff\ue000]/
const RUNNERS = new Set(['if', 'else', 'call', 'start', 'do'])
const GLUED = /^(for|if|else|call|start|do)[/+[\]().:\\"]/i
const FOLDER_NAMES = /^(cd|chdir|pushd|popd)$/i
const FOLDER_GLUED = /^(cd|chdir|pushd|popd)[^a-z0-9]/i

function deny(what: string): CmdReading {
  return { deny: `${STRICT_PREFIX} (${what}), so the command was refused — write the command plainly, without it` }
}

export function strictConstruct(text: string): string | null {
  if (INVISIBLE.test(text)) return 'an invisible or control character'
  if (text.includes('^')) return 'a caret `^`'
  if ((text.match(/%/g) ?? []).length >= 2) return 'two or more `%`: a cmd variable, which cmd replaces before it splits the line'
  if ((text.match(/!/g) ?? []).length >= 2) return 'two or more `!`: a variable that delayed expansion replaces'
  if (text.includes('\\"')) return 'a backslash before a quote'
  return null
}

function quoteConstruct(text: string): string | null {
  if ((text.match(/"/g) ?? []).length % 2 === 1) return 'an unpaired quote'
  const blanked = text.replace(/(^|[\s&|<>()])""(?=[\s&|<>()]|$)/g, '$1  ')
  if (blanked.includes('""')) return 'two quotes inside a word'
  return null
}

function tokenize(text: string, loose: boolean, split: boolean): Tok[] {
  const toks: Tok[] = []
  let cur: W | null = null
  let inQuote = false
  let depth = 0
  let atCommand = true
  const flush = (): void => {
    if (cur !== null) toks.push({ t: 'w', w: cur })
    cur = null
  }
  const add = (ch: string): void => {
    cur ??= { raw: '', v: '', q: false }
    cur.raw += ch
    cur.v += ch
    atCommand = false
  }
  const op = (v: string): void => {
    flush()
    toks.push({ t: 'op', v })
    if (loose) inQuote = false
  }
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const active = loose || !inQuote
    if (c === '"') {
      cur ??= { raw: '', v: '', q: false }
      if (!loose) {
        cur.q = true
        cur.raw += '"'
      }
      inQuote = !inQuote
      atCommand = false
      i++
      continue
    }
    if (active && (c === '&' || c === '|')) {
      if (text[i + 1] === c) {
        op(c + c)
        i += 2
      } else {
        op(c)
        i++
      }
      atCommand = true
      continue
    }
    if (active && c === '\n') {
      op('\n')
      atCommand = true
      i++
      continue
    }
    if (active && c === '(' && !loose && (split || (atCommand && cur === null))) {
      op('(')
      depth++
      atCommand = true
      i++
      continue
    }
    if (active && c === ')' && !loose && (split || depth > 0)) {
      op(')')
      depth = Math.max(0, depth - 1)
      atCommand = false
      i++
      continue
    }
    if (active && (c === '<' || c === '>')) {
      const fd = cur as W | null
      if (fd !== null && !fd.q && /^\d$/.test(fd.v) && text[i - 1] === fd.v) cur = null
      else flush()
      let o = c
      i++
      if (c === '>' && text[i] === '>') {
        o = '>>'
        i++
      }
      if (text[i] === '&') {
        i++
        while (i < text.length && /\d/.test(text[i]!)) i++
        toks.push({ t: 'redir', v: o + '&', target: false })
        continue
      }
      toks.push({ t: 'redir', v: o, target: true })
      continue
    }
    if (active && (c === ' ' || c === '\t' || c === '\r')) {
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

function commandsOf(toks: Tok[]): Cmd[] {
  const out: Cmd[] = []
  let cur: Cmd = { words: [], redirs: [], piped: false }
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!
    if (t.t === 'w') {
      cur.words.push(t.w)
      continue
    }
    if (t.t === 'redir') {
      const next = toks[k + 1]
      if (t.target && next !== undefined && next.t === 'w') {
        cur.redirs.push({ op: t.v, target: next.w })
        k++
      } else if (!t.target) cur.redirs.push({ op: t.v, target: null })
      continue
    }
    out.push(cur)
    cur = { words: [], redirs: [], piped: t.v === '|' }
  }
  out.push(cur)
  return out
}

function q(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

function splitDelims(w: W): W[] {
  const parts: W[] = []
  let raw = ''
  let inQ = false
  const push = (): void => {
    if (raw.length > 0) parts.push({ raw, v: raw.replace(/"/g, ''), q: raw.includes('"') })
    raw = ''
  }
  for (const ch of w.raw) {
    if (ch === '"') inQ = !inQ
    if (!inQ && (ch === ',' || ch === ';' || ch === '=')) {
      push()
      continue
    }
    raw += ch
  }
  push()
  return parts
}

function normalizeHead(words: W[]): W[] {
  let k = 0
  while (k < words.length) {
    const stripped = words[k]!.raw.replace(/^[@,;=]+/, '')
    if (stripped.length > 0) return [...splitDelims({ ...words[k]!, raw: stripped }), ...words.slice(k + 1)]
    k++
  }
  return []
}

function redirText(c: Cmd): string {
  return c.redirs
    .filter((r) => r.target !== null)
    .map((r) => ` ${r.op} ${q(r.target!.v)}`)
    .join('')
}

function folderLine(name: string, args: W[], rooted: RootedFolders): string[] {
  if (name === 'popd') return ['popd']
  if (name === 'pushd') {
    if (args.length === 0) return []
    const host = hostFolder(args[0]!.v)
    if (args.length > 1 || /^[a-z]:(?![\\/])/i.test(args[0]!.v) || /^(\\\\|\/\/)/.test(args[0]!.v) || host === null) return [FOLDER_UNKNOWN]
    return [rootedLine(`pushd -- ${q(host)}`, PUSHD_UNKNOWN, args[0]!.v, rooted)]
  }
  const targets = args.filter((w) => !/^\/d$/i.test(w.v))
  const withD = targets.length !== args.length
  if (targets.length === 0) return []
  if (targets.length > 1) return [FOLDER_UNKNOWN]
  const t = targets[0]!.v
  if (/^(\\\\|\/\/|\/d)/i.test(t)) return [FOLDER_UNKNOWN]
  if (!withD && /^[a-z]:[\\/]/i.test(t)) return [`${FOLDER_UNKNOWN} ${q(t)}`]
  if (/^[a-z]:/i.test(t) && (!withD || !/^[a-z]:[\\/]/i.test(t))) return [FOLDER_UNKNOWN]
  const host = hostFolder(t)
  return host === null ? [FOLDER_UNKNOWN] : [rootedLine(`cd -- ${q(host)}`, FOLDER_UNKNOWN, t, rooted)]
}

export function rootedLine(line: string, unknownLine: string, target: string, rooted: RootedFolders, platform: string = process.platform): string {
  if (platform === 'win32' || !target.startsWith('/')) return line
  rooted.seen = true
  return rooted.unknown ? unknownLine : line
}

export function hostFolder(target: string, platform: string = process.platform): string | null {
  if (platform === 'win32') return target
  if (/^[a-z]:/i.test(target) || target.startsWith('\\')) return null
  return target.replace(/\\/g, '/')
}

export type CmdSpend = (bytes: number, kind: 'fill' | 'read') => string | null

export function spendLines(lines: readonly string[], spend: CmdSpend): string | null {
  let bytes = 0
  for (const l of lines) bytes += Buffer.byteLength(l, 'utf8')
  return bytes === 0 ? null : spend(bytes, 'read')
}

export function slashCut(program: string, rest: string[], redir: string): string[] {
  const slash = program.indexOf('/')
  if (slash <= 0) return []
  const before = program.slice(0, slash)
  if (/[\\:]/.test(before) || /^\.\.?$/.test(before)) return []
  return [[q(before), ...rest].join(' ') + redir, [q(before), q(program.slice(slash)), ...rest].join(' ') + redir]
}

function plainLines(words: W[], redir: string, folderKnown: boolean, rooted: RootedFolders): string[] {
  if (words.length === 0) return []
  const head = words[0]!
  if (FOLDER_NAMES.test(head.v)) return head.q || !folderKnown ? [FOLDER_UNKNOWN] : folderLine(head.v.toLowerCase(), words.slice(1), rooted)
  const glued = folderKnown && words.length === 1 ? /^(?:cd|chdir)(\.\.|\\)$/i.exec(head.raw) : null
  if (glued !== null) return [`${FOLDER_UNKNOWN} ${q(glued[1]!)}`]
  if (FOLDER_GLUED.test(head.raw) || /^[a-z]:$/i.test(head.v)) return [FOLDER_UNKNOWN]
  const rest = words.slice(1).map((w) => q(w.v))
  return [[q(head.v), ...rest].join(' ') + redir, ...(head.q ? [] : slashCut(head.v, rest, redir))]
}

function commandLines(c: Cmd, rooted: RootedFolders, spend: CmdSpend): string[] | string | { deny: string } {
  const words = normalizeHead(c.words)
  const redir = redirText(c)
  if (words.length === 0) return c.redirs.some((r) => r.target !== null) ? [`':'${redir}`] : []
  const head = words[0]!
  if (GLUED.test(head.raw)) return 'a cmd builtin glued to a symbol'
  const name = head.q ? null : head.v.toLowerCase()
  if (name === 'for') return '`for`'
  if (name === null || !RUNNERS.has(name)) {
    const plain = plainLines(words, redir, true, rooted)
    const over = spendLines(plain, spend)
    return over === null ? plain : { deny: over }
  }
  const rest = words.slice(1).flatMap(splitDelims)
  if (rest.length > MAX_BUILTIN_WORDS) return `an \`if\`, \`else\`, \`call\`, \`start\` or \`do\` line longer than ${MAX_BUILTIN_WORDS} words`
  if (rest.some((w) => !w.q && /^for$/i.test(w.v))) return '`for`'
  const conditional = name === 'if' || name === 'else' || name === 'start' || rest.some((w) => /^(if|else|start)$/i.test(w.v))
  const started = name === 'start' || rest.some((w) => /^start$/i.test(w.v))
  const startFolder = started && rest.some((w) => /^\/d/i.test(w.v))
  const lines = new Set<string>()
  for (let k = 0; k < rest.length; k++) {
    const plain = plainLines(rest.slice(k), redir, !conditional && k === 0 && name === 'call', rooted)
    const over = spendLines(plain, spend)
    if (over !== null) return { deny: over }
    for (const l of plain) lines.add(startFolder ? `( ${FOLDER_UNKNOWN} && ${l} )` : l)
  }
  return [...lines]
}

function translate(text: string, loose: boolean, split: boolean, rooted: RootedFolders, spend: CmdSpend): string[] | string | { deny: string } {
  const lines: string[] = []
  for (const c of commandsOf(tokenize(text, loose, split))) {
    const r = commandLines(c, rooted, spend)
    if (typeof r === 'string' || !Array.isArray(r)) return r
    if (r.length === 0) continue
    if (c.piped) {
      const [first, ...more] = r
      if (lines.length > 0) lines[lines.length - 1] += ` | ${first}`
      else lines.push(`':' | ${first}`)
      lines.push(...more)
    } else lines.push(...r)
  }
  return lines
}

export function quoteVariants(text: string, quote: StrictQuote): string[] {
  const trimmed = text.replace(/^[ \t]+/, '')
  if (quote === 'none' || !trimmed.startsWith('"')) return [trimmed]
  const last = trimmed.lastIndexOf('"')
  const stripped = last > 0 ? trimmed.slice(1, last) + trimmed.slice(last + 1) : trimmed.slice(1)
  const inner = last > 0 ? trimmed.slice(1, last) : ''
  const keeps = quote === 'both' || (last > 0 && !inner.includes('"') && !/[&<>()@^|]/.test(inner) && /\s/.test(inner))
  return keeps ? [trimmed, stripped] : [stripped]
}

export function strictReadings(text: string, quote: StrictQuote, spend: CmdSpend = () => null): CmdReading[] {
  const construct = strictConstruct(text)
  if (construct !== null) return [deny(construct)]
  let variants = quoteVariants(text, quote)
  if (text.includes('!')) variants = [...variants, ...variants.map((x) => x.replace('!', ''))]
  const out: CmdReading[] = []
  const seen = new Set<string>()
  for (const v of variants) {
    const qc = quoteConstruct(v)
    if (qc !== null) return [deny(qc)]
    const modes: Array<[boolean, boolean]> = /[()]/.test(v) ? [[false, false], [true, false], [false, true]] : [[false, false], [true, false]]
    for (const [loose, split] of modes) {
      const over = spend(Buffer.byteLength(v, 'utf8'), 'read')
      if (over !== null) return [{ deny: over }]
      const rooted = { unknown: false, seen: false }
      const r = translate(v, loose, split, rooted, spend)
      if (typeof r === 'string') {
        if (loose || split) continue
        return [deny(r)]
      }
      if (!Array.isArray(r)) return [r]
      const results = rooted.seen ? [r, translate(v, loose, split, { unknown: true, seen: false }, spend)] : [r]
      for (const x of results) {
        if (typeof x === 'string') continue
        if (!Array.isArray(x)) return [x]
        const key = x.join('\n')
        if (x.length === 0 || seen.has(key)) continue
        seen.add(key)
        out.push({ bash: key })
      }
    }
  }
  return out
}
