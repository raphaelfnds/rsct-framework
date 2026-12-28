import { createHash } from 'node:crypto'
import { DIALOG_UNCUT, specLabel } from './dialog-text.js'

export const MASK_PLACEHOLDER = '***MASKED***'

const LINE_KEYS = new WeakMap<SecretFinding, string>()

export function findingLineKey(finding: SecretFinding): string | undefined {
  return LINE_KEYS.get(finding)
}

export const SECRET_KEY_PATTERN =
  /\b(jwt[._-]?secret|api[._-]?key|secret|token|password|bearer|credential)\b/i

export const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /^sk-[a-zA-Z0-9]{20,}$/,
  /^AKIA[0-9A-Z]{16}$/,
  /^ntn_[A-Za-z0-9]{40,}$/,
  /^secret_[A-Za-z0-9]{40,}$/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^sk-ant-[A-Za-z0-9_-]{20,}$/,
  /^sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}$/,
  /^gh[pousr]_[A-Za-z0-9]{36}$/,
  /^github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}$/,
  /^ghs_[0-9]+_eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}$/,
  /^eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}$/,
  /^[sr]k_(?:org_)?live_[A-Za-z0-9]{20,}$/,
  /^xox[bpe][.-][A-Za-z0-9.-]{10,}$/,
  /^xapp-[A-Za-z0-9-]{10,}$/,
  /^AIza[0-9A-Za-z_-]{35}$/,
  /^glpat-[A-Za-z0-9_-]{20,}$/,
  /^npm_[A-Za-z0-9]{36}$/,
  /^ASIA[0-9A-Z]{16}$/,
  /^hf_[A-Za-z0-9]{30,}$/,
] as const

export type MaskReason = 'key-name' | 'value-shape'

export interface MaskResult {
  masked: boolean
  value: string
  reason?: MaskReason
}

export function maskIfSecret(key: string, value: string): MaskResult {
  if (value.length === 0) return { masked: false, value }

  if (namesSecret(key)) {
    return { masked: true, value: MASK_PLACEHOLDER, reason: 'key-name' }
  }

  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(value)) {
      return { masked: true, value: MASK_PLACEHOLDER, reason: 'value-shape' }
    }
  }

  return { masked: false, value }
}

const LINE_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[a-zA-Z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bntn_[A-Za-z0-9]{40,}\b/,
  /\bsecret_[A-Za-z0-9]{40,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}\b/,
  /(?<![A-Za-z0-9_-])ghs_[0-9]+_eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_(?:org_)?live_[A-Za-z0-9]{20,}\b/,
  /\bxox[bpe][.-][A-Za-z0-9.-]{10,}/,
  /\bxapp-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\bASIA[0-9A-Z]{16}\b/,
  /\bhf_[A-Za-z0-9]{30,}\b/,
] as const

export type SecretFindingReason = MaskReason | 'extra-pattern'

export interface SecretFinding {
  file: string
  line_number: number | null
  reason: SecretFindingReason
  pattern_id?: string
  excerpt: string
  commit?: string
}

export interface ExtraPattern {
  id: string
  pattern: RegExp
}

export interface CompileExtraResult {
  compiled: ExtraPattern[]
  invalid: Array<{ index: number; pattern: string; error: string }>
}

export function compileExtraPatterns(
  patternStrings: ReadonlyArray<string>,
): CompileExtraResult {
  const compiled: ExtraPattern[] = []
  const invalid: Array<{ index: number; pattern: string; error: string }> = []
  patternStrings.forEach((str, index) => {
    try {
      compiled.push({ id: `extra-${index}`, pattern: new RegExp(str) })
    } catch (err) {
      invalid.push({
        index,
        pattern: str,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })
  return { compiled, invalid }
}

const FILE_HEADER_REGEX = /^\+\+\+\s+(.+?)\s*$/
const HUNK_HEADER_REGEX = /^@@\s+-\d+(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/
const COMBINED_HUNK_HEADER_REGEX = /^(@{3,}) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,(\d+))? \1/
const COMMIT_ID_LINE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
export const KEY_VALUE_REGEX =
  /["']?(?=[a-zA-Z])(?<![a-zA-Z][a-zA-Z0-9_.-]*?)([a-zA-Z](?=([a-zA-Z0-9_.-]+))\2)["']?\s*[:=]\s*["']?([^\s"',;}]+)["']?/g
const EXCERPT_MAX_LENGTH = 160

const C_ESCAPES: Readonly<Record<string, string>> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', '\\': '\\' }

export function unquoteGitPath(path: string): string {
  if (path.length < 2 || !path.startsWith('"') || !path.endsWith('"')) return path
  const chars = Array.from(path.slice(1, -1))
  const bytes: number[] = []
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!
    if (ch !== '\\' || i === chars.length - 1) {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const octal = chars.slice(i + 1, i + 4).join('')
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(parseInt(octal, 8))
      i += 3
      continue
    }
    const next = chars[i + 1]!
    bytes.push(...Buffer.from(C_ESCAPES[next] ?? `\\${next}`, 'utf8'))
    i += 1
  }
  return Buffer.from(bytes).toString('utf8')
}

function headerPath(raw: string): string | null {
  const m = FILE_HEADER_REGEX.exec(raw)
  if (!m?.[1] || m[1] === '/dev/null') return null
  const path = unquoteGitPath(m[1])
  return path.startsWith('b/') ? path.slice(2) : path
}

export function normalizeDiffLine(raw: string): string {
  const withoutNul = raw.includes('\0') ? raw.replace(/\0/g, '') : raw
  return withoutNul.endsWith('\r') ? withoutNul.slice(0, -1) : withoutNul
}

export interface DiffScanner {
  line(raw: string): void
  readonly findings: SecretFinding[]
}

export function scanDiffForSecrets(
  diff: string,
  extraPatterns: ReadonlyArray<ExtraPattern> = [],
): SecretFinding[] {
  const scanner = createDiffScanner(extraPatterns)
  for (const raw of diff.split('\n')) scanner.line(raw)
  return scanner.findings
}

export function holdsSecret(text: string, extraPatterns: ReadonlyArray<ExtraPattern> = []): boolean {
  const lines = text.split(/\r\n|\r|\n/)
  return scanDiffForSecrets(['diff --git a/text b/text', '+++ b/text', `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n'), extraPatterns).length > 0
}

const ADDRESS_WITH_LOGIN = /:\/\/[^/?#\s@:]*:[^/?#\s@]+@|https?:\/\/[^/?#\s@]+@/i

export function looksSecret(value: string, extra: ReadonlyArray<ExtraPattern>, shown: string = specLabel(value, DIALOG_UNCUT)): boolean {
  const both = `${value}\n${shown}`
  return ADDRESS_WITH_LOGIN.test(both) || holdsSecret(both, extra)
}

export function someLineLooksSecret(text: string, extra: ReadonlyArray<ExtraPattern>): boolean {
  return looksSecret(text, extra, text.split(/\r\n|\r|\n/).map((line) => specLabel(line, DIALOG_UNCUT)).join('\n'))
}

const KEY_LABEL = /^[A-Z ]*$/
const KEY_BODY = /^(?:[A-Za-z0-9+/]*={0,2}|=[A-Za-z0-9+/]{4}|(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset|MessageID): .*)$/
const LOGIN_IN_ADDRESS = /:\/\/([^/?#\s]+)@/g
const NAME = /[A-Za-z_][A-Za-z0-9_.-]*/g
const TYPED = /["'`]?\]?[?!]?[ \t]*:[ \t]*[A-Za-z_&*[][\w.<>[\]|, \t?&*']*=(?![=>])[ \t]*/y
const DECLARED = /[ \t]+[A-Za-z_*[][\w.*[\]]*[ \t]*=(?![=>])[ \t]*/y
const QUOTE_PREFIX = /(?:u8|[bBrRuUfFlL]{1,2}|[@$]{1,2}|\\)(?=["'`])/y
const OPERATOR = /(?:\\?["'`])?\]?[ \t]*(:=|=>|===|!==|==|!=|=|:)[ \t]*/y
const UNQUOTED = /[^\s"'`,;}\])&]+/y
const NEXT_WORD = /[ \t]+[^\s"'`,;}\])&]+/y
const KEY_PAIR = /^(?:private|secret|access|signing|encryption|master|client)_key$/i
const AUTHORIZATION = /^authorization$/i
const SCHEME_VALUE = /^(?:bearer|basic|token)$/i
const TYPE_WORD = /^(?:string|number|boolean|bool|str|int|any|unknown|null|undefined|none|true|false)$/i
const COMPARISON = new Set(['===', '!==', '==', '!='])
const QUOTES = new Set(['"', "'", '`'])

function everywhere(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
}

function isUpper(c: string): boolean {
  return c >= 'A' && c <= 'Z'
}

function isLower(c: string): boolean {
  return c >= 'a' && c <= 'z'
}

function nameWords(key: string): string[] {
  const words: string[] = []
  let word = ''
  for (let i = 0; i < key.length; i++) {
    const c = key[i]!
    if (c === '_' || c === '.' || c === '-') {
      if (word.length > 0) words.push(word)
      word = ''
      continue
    }
    const prev = key[i - 1] ?? ''
    const breaks = isUpper(c) && (isLower(prev) || (prev >= '0' && prev <= '9') || (isUpper(prev) && isLower(key[i + 1] ?? '')))
    if (breaks && word.length > 0) {
      words.push(word)
      word = ''
    }
    word += c
  }
  if (word.length > 0) words.push(word)
  return words
}

function namesSecret(key: string, authorization = true): boolean {
  if (SECRET_KEY_PATTERN.test(key)) return true
  const words = nameWords(key)
  return words.some((w, i) => {
    if (SECRET_KEY_PATTERN.test(w) || (authorization && AUTHORIZATION.test(w))) return true
    if (i === 0) return false
    const pair = `${words[i - 1]}_${w}`
    return SECRET_KEY_PATTERN.test(pair) || KEY_PAIR.test(pair)
  })
}

function closingQuote(line: string, quote: string, from: number): number {
  for (let j = from; j < line.length; j++) {
    if (line[j] === '\\') {
      j++
      continue
    }
    if (line[j] !== quote) continue
    if (line[j + 1] === quote) {
      j++
      continue
    }
    return j
  }
  return -1
}

function stickyAt(pattern: RegExp, line: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(line)
}

function assignmentSpans(line: string, isName: (name: string) => boolean = namesSecret): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  let run: [number, number] = [-1, -1]
  let budget = 2 * line.length + 1024
  let toEnd = false
  const valueAt = (start: number, operator: string): void => {
    const prefix = stickyAt(QUOTE_PREFIX, line, start)
    const open = prefix !== null ? start + prefix[0].length : start
    const quote = line[open] ?? ''
    if (QUOTES.has(quote)) {
      const closing = closingQuote(line, quote, open + 1)
      const end = closing >= 0 ? closing : line.length
      budget -= end - open
      if (budget < 0 || closing < 0) {
        spans.push([open + 1, line.length])
        toEnd = true
      } else if (end > open + 1) {
        spans.push([open + 1, end])
      }
      return
    }
    if (COMPARISON.has(operator)) return
    if (start < run[0] || start >= run[1]) {
      const value = stickyAt(UNQUOTED, line, start)
      if (value === null) return
      run = [start, start + value[0].length]
    }
    const word = run[1] - start <= 9 ? line.slice(start, run[1]) : ''
    if (TYPE_WORD.test(word)) return
    let end = run[1]
    if (SCHEME_VALUE.test(word)) {
      const next = stickyAt(NEXT_WORD, line, end)
      if (next !== null) end += next[0].length
    }
    spans.push([start, end])
  }
  for (const m of line.matchAll(everywhere(NAME))) {
    if (toEnd) break
    if (!isName(m[0])) continue
    const after = m.index + m[0].length
    const typed = stickyAt(TYPED, line, after) ?? stickyAt(DECLARED, line, after)
    if (typed !== null) valueAt(after + typed[0].length, '=')
    const plain = stickyAt(OPERATOR, line, after)
    if (plain !== null) valueAt(after + plain[0].length, plain[1]!)
  }
  return spans
}

function patternSpans(line: string, pattern: RegExp, offset: number, spans: Array<[number, number]>): void {
  for (const m of line.matchAll(everywhere(pattern))) if (m[0].length > 0) spans.push([offset + m.index, offset + m.index + m[0].length])
}

function secretSpans(line: string, extra: ReadonlyArray<ExtraPattern>): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const pattern of LINE_VALUE_PATTERNS) patternSpans(line, pattern, 0, spans)
  const content = line.endsWith('\r') ? line.slice(0, -1) : line
  const diffLine = /^[-+ ]/.test(content)
  for (const { pattern } of extra) {
    patternSpans(content, pattern, 0, spans)
    if (diffLine) patternSpans(content.slice(1), pattern, 1, spans)
  }
  for (const span of assignmentSpans(line)) spans.push(span)
  for (const m of line.matchAll(LOGIN_IN_ADDRESS)) spans.push([m.index + 3, m.index + 3 + m[1]!.length])
  return spans
}

function maskSpans(line: string, spans: Array<[number, number]>): string {
  const merged: Array<[number, number]> = []
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  const pieces: string[] = []
  let at = 0
  for (const [start, end] of merged) {
    pieces.push(line.slice(at, start), MASK_PLACEHOLDER)
    at = end
  }
  pieces.push(line.slice(at))
  return pieces.join('')
}

function keyMarker(line: string, word: 'BEGIN' | 'END'): boolean {
  const open = `-----${word} `
  for (let at = line.indexOf(open); at >= 0; at = line.indexOf(open, at + 1)) {
    const from = at + open.length
    const close = line.indexOf('-----', from)
    if (close < 0) return false
    const label = line.slice(from, close)
    if (label.includes('PRIVATE KEY') && KEY_LABEL.test(label)) return true
  }
  return false
}

function keyBody(line: string): boolean {
  return KEY_BODY.test(line.replace(/^[-+ ]/, '').trim())
}

export function maskSecretText(text: string, extra: ReadonlyArray<ExtraPattern> = []): { text: string; lines: number[] } {
  const masked: number[] = []
  let inKey = false
  const out = text.split('\n').map((line, i) => {
    if (inKey && !keyMarker(line, 'END') && !keyBody(line)) inKey = false
    if (inKey || keyMarker(line, 'BEGIN')) {
      inKey = !keyMarker(line, 'END')
      masked.push(i + 1)
      return MASK_PLACEHOLDER
    }
    const spans = secretSpans(line, extra)
    if (spans.length === 0) return line
    masked.push(i + 1)
    return maskSpans(line, spans)
  })
  return { text: out.join('\n'), lines: masked }
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|java|kts?|cs|php|rs|swift|scala|c|cc|cpp|h|hpp|dart|lua|exs?|vue|svelte)$/i
const SCHEME_WITH_WORD = /^(?:bearer|basic|token)[ \t]+\S/i
const REFERENCE = /^(?:\$\{|\$\(|\$[A-Za-z_][A-Za-z0-9_]*$|%[A-Za-z_][A-Za-z0-9_]*%$)/
const SECRET_WORD_HINT = /secret|key|token|password|bearer|credential|authorization/i
const AUTHORIZATION_HINT = /authorization/i
let lineValuesEverywhere: RegExp[] | null = null

function stringPositions(line: string): Uint8Array {
  const inside = new Uint8Array(line.length + 1)
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    inside[i] = quote === '' ? 0 : 1
    const c = line[i]!
    if (c === '\\') {
      if (i + 1 < line.length) inside[i + 1] = quote === '' ? 0 : 1
      i++
      continue
    }
    if (quote === '' && QUOTES.has(c)) quote = c
    else if (c === quote) quote = ''
  }
  inside[line.length] = quote === '' ? 0 : 1
  return inside
}

function namesOnlyAuthorization(name: string): boolean {
  return !namesSecret(name, false) && namesSecret(name)
}

function literalSecretAssigned(file: string, line: string): boolean {
  if (!SECRET_WORD_HINT.test(line)) return false
  const code = CODE_FILE.test(file)
  let inside: Uint8Array | null = null
  const literal = ([start, end]: [number, number]): boolean => {
    const value = line.slice(start, end)
    if (REFERENCE.test(value) || TYPE_WORD.test(value)) return false
    if (!code) return true
    if (QUOTES.has(line[start - 1] ?? '')) return !value.includes('${')
    inside ??= stringPositions(line)
    return inside[start] === 1
  }
  if (assignmentSpans(line, (name) => namesSecret(name, false)).some(literal)) return true
  if (!AUTHORIZATION_HINT.test(line)) return false
  return assignmentSpans(line, namesOnlyAuthorization).some((span) => SCHEME_WITH_WORD.test(line.slice(span[0], span[1])) && literal(span))
}

function lineExcerpt(line: string, shown: readonly string[], extra: ReadonlyArray<ExtraPattern>): string {
  const spans = secretSpans(line, extra)
  for (const text of shown) {
    for (let at = line.indexOf(text); at >= 0; at = line.indexOf(text, at + 1)) spans.push([at, at + text.length])
  }
  const masked = spans.length > 0 ? maskSpans(line, spans) : line
  return masked.length > EXCERPT_MAX_LENGTH ? `${masked.slice(0, EXCERPT_MAX_LENGTH - 3)}...` : masked
}

export function createDiffScanner(extraPatterns: ReadonlyArray<ExtraPattern> = []): DiffScanner {
  const findings: SecretFinding[] = []
  let currentFile: string | null = null
  let currentCommit: string | null = null
  let inHunk = false
  let parents = 1
  let oldLeft: number[] = [0]
  let newLeft = 0
  let newLineNumber = 0

  const found = (finding: SecretFinding, content: string): void => {
    const recorded = currentCommit === null ? finding : { ...finding, commit: currentCommit }
    LINE_KEYS.set(recorded, createHash('sha256').update(content).digest('hex'))
    findings.push(recorded)
  }

  const scanAddedLine = (file: string, lineNumber: number, content: string): void => {
    const shown: string[] = []
    let shape = false
    LINE_VALUE_PATTERNS.forEach((pattern, i) => {
      if (!pattern.test(content)) return
      lineValuesEverywhere ??= LINE_VALUE_PATTERNS.map(everywhere)
      for (const m of content.matchAll(lineValuesEverywhere[i]!)) {
        if (m[0].length === 0) continue
        shown.push(m[0])
        shape = true
      }
    })
    let named = false
    KEY_VALUE_REGEX.lastIndex = 0
    let kv: RegExpExecArray | null
    while ((kv = KEY_VALUE_REGEX.exec(content)) !== null) {
      if (kv[1] && kv[3] && SECRET_KEY_PATTERN.test(kv[1])) {
        shown.push(kv[3])
        named = true
      }
    }
    if (!shape && !named) named = literalSecretAssigned(file, content)
    let extraHit: { id: string; text: string } | null = null
    for (const { id, pattern } of extraPatterns) {
      pattern.lastIndex = 0
      const m = pattern.exec(content)
      if (m && m[0].length > 0) {
        extraHit = { id, text: m[0] }
        shown.push(m[0])
        break
      }
    }
    if (!shape && !named && extraHit === null) return
    const excerpt = lineExcerpt(content, shown, extraPatterns)
    if (shape) found({ file, line_number: lineNumber, reason: 'value-shape', excerpt }, content)
    else if (named) found({ file, line_number: lineNumber, reason: 'key-name', excerpt }, content)
    if (extraHit !== null) found({ file, line_number: lineNumber, reason: 'extra-pattern', pattern_id: extraHit.id, excerpt }, content)
  }

  const hunkLine = (input: string): boolean => {
    const raw = input === '' ? ' '.repeat(parents) : input
    const prefix = raw.slice(0, parents)
    if (prefix.length !== parents || !/^[ +-]+$/.test(prefix)) return false
    const removed = prefix.includes('-')
    if (!removed) {
      if (currentFile && !prefix.includes(' ')) scanAddedLine(currentFile, newLineNumber, raw.slice(parents))
      newLineNumber++
      newLeft--
    }
    for (let i = 0; i < parents; i++) {
      if (prefix[i] === (removed ? '-' : ' ')) oldLeft[i] = (oldLeft[i] ?? 0) - 1
    }
    return true
  }

  const openHunk = (counts: number[], start: number, newCount: number): void => {
    parents = counts.length
    oldLeft = counts
    newLineNumber = start
    newLeft = newCount
    inHunk = newLeft > 0 || oldLeft.some((n) => n > 0)
  }

  const line = (input: string): void => {
    const raw = normalizeDiffLine(input)
    if (inHunk) {
      if (!hunkLine(raw) && !raw.startsWith('\\')) inHunk = false
      if (inHunk) {
        if (newLeft <= 0 && oldLeft.every((n) => n <= 0)) inHunk = false
        return
      }
    }
    if (COMMIT_ID_LINE.test(raw)) {
      currentCommit = raw
      currentFile = null
      return
    }
    if (raw.startsWith('diff ')) {
      currentFile = null
      return
    }
    const hunk = HUNK_HEADER_REGEX.exec(raw)
    if (hunk?.[2]) {
      openHunk([hunk[1] === undefined ? 1 : parseInt(hunk[1], 10)], parseInt(hunk[2], 10), hunk[3] === undefined ? 1 : parseInt(hunk[3], 10))
      return
    }
    const combined = COMBINED_HUNK_HEADER_REGEX.exec(raw)
    if (combined?.[3]) {
      const ranges = combined[2]!.trim().split(' ').map((r) => (r.includes(',') ? parseInt(r.slice(r.indexOf(',') + 1), 10) : 1))
      if (ranges.length === combined[1]!.length - 1) {
        openHunk(ranges, parseInt(combined[3], 10), combined[4] === undefined ? 1 : parseInt(combined[4], 10))
        return
      }
    }
    if (raw.startsWith('+++')) currentFile = headerPath(raw)
  }

  return { line, findings }
}
