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
] as const

export type MaskReason = 'key-name' | 'value-shape'

export interface MaskResult {
  masked: boolean
  value: string
  reason?: MaskReason
}

export function maskIfSecret(key: string, value: string): MaskResult {
  if (value.length === 0) return { masked: false, value }

  if (SECRET_KEY_PATTERN.test(key)) {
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

function maskExcerpt(line: string, matched: string): string {
  const masked = matched.length > 0 ? line.split(matched).join(MASK_PLACEHOLDER) : line
  return masked.length > EXCERPT_MAX_LENGTH
    ? `${masked.slice(0, EXCERPT_MAX_LENGTH - 3)}...`
    : masked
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
    let valueShapeHit = false
    for (const pattern of LINE_VALUE_PATTERNS) {
      const m = pattern.exec(content)
      if (m) {
        found({ file, line_number: lineNumber, reason: 'value-shape', excerpt: maskExcerpt(content, m[0]) }, content)
        valueShapeHit = true
        break
      }
    }

    if (!valueShapeHit) {
      KEY_VALUE_REGEX.lastIndex = 0
      let kv: RegExpExecArray | null
      while ((kv = KEY_VALUE_REGEX.exec(content)) !== null) {
        const key = kv[1]
        const value = kv[3]
        if (key && value && SECRET_KEY_PATTERN.test(key)) {
          found({ file, line_number: lineNumber, reason: 'key-name', excerpt: maskExcerpt(content, value) }, content)
          break
        }
      }
    }

    for (const { id, pattern } of extraPatterns) {
      pattern.lastIndex = 0
      const m = pattern.exec(content)
      if (m && m[0].length > 0) {
        found({
          file,
          line_number: lineNumber,
          reason: 'extra-pattern',
          pattern_id: id,
          excerpt: maskExcerpt(content, m[0]),
        }, content)
        break
      }
    }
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
