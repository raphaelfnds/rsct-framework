import { execFileSync } from 'node:child_process'
import {
  resolveBash,
  bashBin,
  explainWrongBash,
  type BashResolution,
} from './resolve-bash.js'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, basename } from 'node:path'

export interface BashBlock {
  source: string
  startLine: number
  code: string
  isScript: boolean
  skip: boolean
  skipReason?: string
}

export type Severity = 'error' | 'warn'

export interface Finding {
  rule: string
  severity: Severity
  line: number
  message: string
}

const SKIP_DIRECTIVE = '# rsct-lint:skip'
const ILLUSTRATIVE = [/❌/, /\bNÃO usar\b/i, /\bPROIBIDO\b/i]

function skipState(code: string): { skip: boolean; reason?: string } {
  if (code.includes(SKIP_DIRECTIVE)) return { skip: true, reason: 'rsct-lint:skip directive' }
  for (const re of ILLUSTRATIVE) {
    if (re.test(code)) return { skip: true, reason: `illustrative sentinel ${re}` }
  }
  return { skip: false }
}

export function extractBashBlocks(markdown: string, source: string): BashBlock[] {
  const lines = markdown.split('\n')
  const blocks: BashBlock[] = []
  let inBlock = false
  let fenceLine = 0
  let buf: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!inBlock && /^```bash\s*$/.test(line)) {
      inBlock = true
      fenceLine = i + 1
      buf = []
      continue
    }
    if (inBlock && /^```\s*$/.test(line)) {
      const code = buf.join('\n')
      const s = skipState(code)
      blocks.push({ source, startLine: fenceLine, code, isScript: false, skip: s.skip, ...(s.reason !== undefined && { skipReason: s.reason }) })
      inBlock = false
      continue
    }
    if (inBlock) buf.push(line)
  }
  return blocks
}

function flagLetters(argsPortion: string): string {
  return [...argsPortion.matchAll(/(?:^|\s)-([A-Za-z]+)/g)].map((m) => m[1]).join('')
}

function blockLines(code: string): string[] {
  return code.split('\n').map((l) => l.replace(/\r$/, ''))
}

export interface LintOptions {
  phantomVars?: boolean
}

export function lintBlock(block: BashBlock, opts: LintOptions = {}): Finding[] {
  if (block.skip) return []
  const findings: Finding[] = []
  const lines = blockLines(block.code)
  const whole = lines.join('\n')

  lines.forEach((line, idx) => {
    const ln = idx + 1

    if (/^\s*#/.test(line)) return

    const grepM = line.match(/\bgrep\b(.*)$/)
    if (grepM) {
      const flags = flagLetters(grepM[1]!)
      if (flags.includes('i') && flags.includes('F')) {
        findings.push({ rule: 'AP7', severity: 'error', line: ln,
          message: 'grep with both -i and -F crashes Git Bash grep 3.0 (CAP-41). Use tr to case-fold + -F, or tr+case glob.' })
      }
      if (/\\\|/.test(grepM[1]!) && !flags.includes('E') && !flags.includes('P')) {
        findings.push({ rule: 'AP2', severity: 'error', line: ln,
          message: 'grep BRE alternation \\| fails silently on BSD grep (macOS) (CAP-18/21). Use -E "(a|b)".' })
      }
    }

    const sedM = line.match(/\bsed\b(.*)$/)
    if (sedM) {
      const flags = flagLetters(sedM[1]!)
      if (/\\\|/.test(sedM[1]!) && !flags.includes('E') && !flags.includes('r')) {
        findings.push({ rule: 'AP2', severity: 'error', line: ln,
          message: 'sed BRE alternation \\| is not portable (CAP-18). Use -E and a char class.' })
      }
      if (/s\|/.test(sedM[1]!) && /\\\||\[\|\]/.test(sedM[1]!)) {
        findings.push({ rule: 'AP3', severity: 'warn', line: ln,
          message: 'sed using | as the s/// delimiter while the pattern contains a literal pipe (CAP-17). Use # delimiter + [|] char class.' })
      }
    }
  })

  lines.forEach((line, idx) => {
    if (/^\s*#/.test(line)) return
    if (/\|\s*while\b/.test(line)) {
      findings.push({ rule: 'AP1', severity: 'warn', line: idx + 1,
        message: 'pipe into `while` runs the loop in a subshell — outer vars/counters are lost (CAP-13/19). Use `while …; do …; done < <(cmd)`.' })
    }
  })

  const codeLines = lines.filter((l) => !/^\s*(#|\/\/)/.test(l))
  const code = codeLines.join('\n')
  const parsesWholeFile = /JSON\.parse\s*\([^)]*readFileSync/.test(code)
  const stringifiesWhole = /JSON\.stringify\s*\([^)]*,\s*null\s*,/.test(code)
  if (parsesWholeFile && stringifiesWhole) {
    const isException = /\.mcp\.json|settings\.json/.test(whole)
    if (!isException) {
      const ln = lines.findIndex((l) => /JSON\.stringify\s*\([^)]*,\s*null\s*,/.test(l) && !/^\s*(#|\/\/)/.test(l)) + 1
      findings.push({ rule: 'AP5', severity: 'warn', line: ln,
        message: 'whole-file JSON.parse(readFileSync)→JSON.stringify(…,null,2) reformats the managed file (CAP-9→15). Use text-splice/sed unless it is the documented settings.json/.mcp.json exception.' })
    }
  }

  if (!block.isScript) {
    const definesShaHelper = /sha256_compute\s*\(\s*\)\s*\{/.test(whole)
    const usesSha = /sha256sum|shasum|sha256_compute|openssl dgst/.test(whole)
    const usesAnchoredAwk = /awk[^\n]*\/\^[^\n]*\$\//.test(whole)
    const stripsCr = /tr -d ['"]?\\r['"]?/.test(whole)
    if ((usesSha || usesAnchoredAwk) && !stripsCr && !definesShaHelper) {
      findings.push({ rule: 'AP4', severity: 'warn', line: 0,
        message: 'SHA / $-anchored regex without `tr -d \\r` first — CRLF residue breaks the match on Windows (CAP-10/16).' })
    }

    if (opts.phantomVars) findings.push(...detectPhantomVars(lines))
  }

  return findings
}

function detectPhantomVars(lines: string[]): Finding[] {
  const assigned = new Set<string>()
  const usedAt = new Map<string, number>()
  const NAME = /[A-Za-z_][A-Za-z0-9_]*/
  lines.forEach((line, idx) => {
    const a = line.match(new RegExp(`^\\s*(?:export\\s+|local\\s+)?(${NAME.source})\\s*\\+?=`))
    if (a) assigned.add(a[1]!)
    for (const m of line.matchAll(new RegExp(`\\bread\\b[^\\n]*?\\b(${NAME.source})`, 'g'))) assigned.add(m[1]!)
    for (const m of line.matchAll(new RegExp(`\\bfor\\s+(${NAME.source})\\s+in\\b`, 'g'))) assigned.add(m[1]!)
    for (const m of line.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)(:[-=?+][^}]*)?\}?/g)) {
      const name = m[1]!
      const hasFallback = !!m[2]
      if (!hasFallback && !usedAt.has(name)) usedAt.set(name, idx + 1)
    }
  })
  const SPECIAL = new Set(['HOME', 'PWD', 'PATH', 'USER', 'SHELL', 'OSTYPE', 'HOSTNAME', 'BASH_SOURCE', 'IFS', 'PS1', 'RANDOM', 'LINENO', 'TMPDIR'])
  const findings: Finding[] = []
  for (const [name, line] of usedAt) {
    if (assigned.has(name)) continue
    if (SPECIAL.has(name)) continue
    if (/^[0-9]+$/.test(name)) continue
    findings.push({ rule: 'AP6', severity: 'warn', line,
      message: `variable $${name} is used but never assigned in this block and has no \${${name}:-default} fallback — confirm it is set by a prior phase, else it silently expands to empty (CAP-18 AUDIT-A).` })
  }
  return findings
}

let _bashChecked = false
let _bashOk = false

export function bashAvailable(): boolean {
  if (_bashChecked) return _bashOk
  _bashChecked = true
  const r = resolveBash()
  if (process.platform === 'win32') {
    _bashOk = r.kind === 'ok'
    return _bashOk
  }
  try {
    execFileSync(bashBin(), ['--version'], { stdio: 'ignore' })
    _bashOk = true
  } catch {
    _bashOk = false
  }
  return _bashOk
}

export function bashSyntaxCheck(code: string): { ok: boolean; error?: string } {
  try {
    execFileSync(bashBin(), ['-n'], { input: code, stdio: ['pipe', 'ignore', 'pipe'] })
    return { ok: true }
  } catch (e: unknown) {
    const err = e as { stderr?: Buffer | string; message?: string }
    const stderr = err.stderr ? err.stderr.toString().trim() : err.message ?? 'bash -n failed'
    return { ok: false, error: stderr }
  }
}

export function assertBashPolicy(
  required: boolean,
  available: boolean,
  resolution: BashResolution = resolveBash(),
): void {
  if (!required || available) return
  throw new Error(
    resolution.kind === 'wrong'
      ? `RSCT_REQUIRE_BASH is set and a bash was found, but it is not usable.\n${explainWrongBash(resolution)}`
      : 'RSCT_REQUIRE_BASH is set but `bash` was not found on PATH. The bash -n gate ' +
        'would silently skip — failing instead (a green CI that tested nothing is the ' +
        'failure class T0 exists to prevent).',
  )
}

export function repoRoot(testDir: string): string {
  return resolve(testDir, '..', '..', '..')
}

export function loadPromptBlocks(root: string): BashBlock[] {
  const dir = resolve(root, 'prompts')
  const blocks: BashBlock[] = []
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
    const md = readFileSync(resolve(dir, f), 'utf8')
    blocks.push(...extractBashBlocks(md, f))
  }
  return blocks
}

export function loadScriptBlocks(root: string): BashBlock[] {
  const dir = resolve(root, 'scripts')
  return readdirSync(dir)
    .filter((n) => n.endsWith('.sh'))
    .sort()
    .map((f) => {
      const code = readFileSync(resolve(dir, f), 'utf8')
      const s = skipState(code)
      return { source: basename(f), startLine: 1, code, isScript: true, skip: s.skip, ...(s.reason !== undefined && { skipReason: s.reason }) }
    })
}
