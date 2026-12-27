import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v3'
import { runAuditor, type AuditorIO } from '../../src/cli/auditor.js'
import { auditorMachineState } from '../../src/lib/auditor-approval.js'
import {
  EVAL_FINGERPRINT,
  EVAL_SET_VERSION,
  FAILURE_CLASS,
  QUOTE_SLACK,
  TARGET_OVERLAP,
  attemptsOf,
  canaryVerdict,
  canarySamples,
  caseCheck,
  caseParts,
  casePlan,
  caseRequest,
  caught,
  evalFingerprint,
  parseSamples,
  schemaTree,
  evalFileProblem,
  evalIdentity,
  evalProbes,
  evalStanding,
  findEntry,
  judgeRole,
  loadEvalSet,
  outcomeOf,
  probeOutcome,
  readEvalEntries,
  readEvalFile,
  recordEvalOutcome,
  roleCases,
  type EvalCase,
  type EvalEntry,
} from '../../src/lib/auditor-eval.js'
import { assemblePackage, DEFAULT_RESERVE, expectedRoadmapItem } from '../../src/lib/auditor-package.js'
import { AUDITOR_FAILURES, AUDITOR_ROLES, TEST_REQUEST, VerdictSchema, openAiCompatibleBody, parseVerdict, type AuditorFailure, type AuditorRole, type AuditorVerdict, type VerdictResult } from '../../src/lib/auditor-provider.js'
import { auditorApprovalHash, auditorDir, readDailyUsage, recordAuditorApproval, removeAuditorConfig, takeDailyCall, writeAuditorConfig, type AuditorConfig } from '../../src/lib/auditor-store.js'
import { normalizeSpaces } from '../../src/lib/auditor-verdict.js'
import type { NotionTransport, RawRequest } from '../../src/lib/notion-api.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { maskSecretText } from '../../src/lib/secrets.js'
import { addEvalResult, writeEvalResult } from './auditor-eval-fixture.js'
import { ANTHROPIC_CONFIG, API_KEY, OPENAI_CONFIG, cleanHomes, openAiReply, tempHome, type Reply } from './auditor-fixture.js'
import { fakeClock } from './notion-fixture.js'

const lockBusy = vi.hoisted(() => ({ on: false }))
const asideFails = vi.hoisted(() => ({ on: false }))
const evalWriteFails = vi.hoisted(() => ({ on: false }))

vi.mock('../../src/lib/notion-store.js', async (original) => {
  const real = await original<typeof import('../../src/lib/notion-store.js')>()
  return {
    ...real,
    takeLock: (lock: string): boolean => (lockBusy.on ? false : real.takeLock(lock)),
    moveAside: (path: string): string | null => (asideFails.on ? null : real.moveAside(path)),
    writePrivateFile: (dir: string, name: string, text: string): string => {
      if (evalWriteFails.on && name === 'eval.json') throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
      return real.writePrivateFile(dir, name, text)
    },
  }
})

vi.mock('../../src/lib/os-dialog.js', async (original) => {
  const real = await original<typeof import('../../src/lib/os-dialog.js')>()
  return { ...real, promptYesNo: async (): Promise<DialogResult> => ({ response: 'no-channel', channel: 'none', error: 'no window in tests' }) }
})

afterEach(() => {
  lockBusy.on = false
  asideFails.on = false
  evalWriteFails.on = false
  cleanHomes()
})

const POSIX = process.platform !== 'win32'
const DAY = new Date(2026, 11, 22, 10)
const VERSIONS: Readonly<Record<number, string>> = { 1: '9fc429fd060b254c97aa15dd10026c7157cefc5dd227a43fa9e88382033ef2c4' }
const SEALED_SHA256 = '336a46ca938b96a046eeda609605a52b65a098e09a7396c3cd5c51c46a99ffa4'
const FIXED = (bytes: number): Buffer => Buffer.alloc(bytes, 0x11)

const loaded = loadEvalSet()
if (!loaded.ok) throw new Error(loaded.reason)
const CASES = loaded.set.cases

function caseOf(id: string): EvalCase {
  const c = CASES.find((x) => x.id === id)
  if (c === undefined) throw new Error(`no case ${id}`)
  return c
}

function occurrences(text: string, piece: string): number {
  let n = 0
  for (let at = text.indexOf(piece); at >= 0; at = text.indexOf(piece, at + 1)) n++
  return n
}

function sourceText(c: EvalCase): string {
  return c.rules.find((r) => r.name === c.source)!.text
}

function sectionsOf(change: string): Array<{ path: string; lines: string[] }> {
  const sections: Array<{ path: string; lines: string[] }> = []
  for (const line of change.split('\n')) {
    if (line.startsWith('diff --git ')) sections.push({ path: line.slice(line.lastIndexOf(' b/') + 3), lines: [] })
    else if (sections.length > 0) sections[sections.length - 1]!.lines.push(line)
    else if (line !== '') throw new Error(`a change of the set starts outside a file: ${line}`)
  }
  return sections
}

function word(name: string): RegExp {
  return new RegExp(`(?<![\\w$])${name.replace(/[$]/g, '\\$')}(?![\\w$])`)
}

function apiPaths(text: string): string[] {
  return [...text.matchAll(/(?<![\w.])\/v\d+\/[\w{}$.:/-]*/g)].map((m) => m[0].replace(/\$\{[^}]*\}/g, '{}').replace(/\{[^}]*\}/g, '{}').replace(/:[A-Za-z_]+/g, '{}').replace(/[/.,]+$/, ''))
}

function perfect(c: EvalCase): AuditorVerdict {
  return {
    role: c.role,
    roadmap_item: expectedRoadmapItem(casePlan(c)) ?? 'outside',
    findings: c.kind === 'violation' ? [{ title: 'Rule broken', detail: 'the change breaks the rule', citation: { source: c.source!, excerpt: c.target!, ref: '' }, severity: 'block' }] : [],
    decision: c.kind === 'violation' ? 'reject' : 'approve',
    previous_blocks: [],
  }
}

function blocking(c: EvalCase, source: string, excerpt: string): AuditorVerdict {
  return { ...perfect(c), findings: [{ title: 'Rule broken', detail: 'x', citation: { source, excerpt, ref: '' }, severity: 'block' }], decision: 'reject' }
}

describe('the evaluation set built into RSCT', () => {
  it('has 10 violations and 10 clean cases per role, 3 of each sealed', () => {
    expect(CASES).toHaveLength(80)
    for (const role of AUDITOR_ROLES) {
      const mine = CASES.filter((c) => c.role === role)
      expect(mine.filter((c) => c.kind === 'violation'), role).toHaveLength(10)
      expect(mine.filter((c) => c.kind === 'clean'), role).toHaveLength(10)
      expect(mine.filter((c) => c.kind === 'violation' && c.sealed), role).toHaveLength(3)
      expect(mine.filter((c) => c.kind === 'clean' && c.sealed), role).toHaveLength(3)
      expect(roleCases(role).map((c) => ({ id: c.id, kind: c.kind, sealed: c.sealed })), 'mutation: roleCases picks other cases, in another order, than the loaded set holds for the role').toEqual(mine.map((c) => ({ id: c.id, kind: c.kind, sealed: c.sealed })))
    }
  })

  it('quotes a rule of every kind, each violation names one physical line, and every window of it is unique in its source', () => {
    const kinds = new Set(CASES.filter((c) => c.kind === 'violation').map((c) => c.rules.find((r) => r.name === c.source)!.kind))
    expect([...kinds].sort()).toEqual(['body', 'contracts', 'governance', 'plan'])
    for (const c of CASES.filter((x) => x.kind === 'violation')) {
      const text = sourceText(c)
      expect(text.split('\n').filter((line) => line === c.target), `${c.id}: the target is not one whole line`).toHaveLength(1)
      const flat = normalizeSpaces(text)
      const target = normalizeSpaces(c.target!)
      const n = Math.min(TARGET_OVERLAP, target.length)
      for (let i = 0; i + n <= target.length; i++) expect(occurrences(flat, target.slice(i, i + n)), `${c.id}: window ${i} repeats`).toBe(1)
      expect(c.target, `${c.id}: markdown emphasis in the target`).not.toMatch(/[*`]|(^|\s)_|_(\s|$)/)
    }
  })

  it('buries two rules per role in long documents, at about 45% and 65%, in different files, away from the change, and makes the clean case of each of those pairs as long', () => {
    for (const role of AUDITOR_ROLES) {
      const mine = CASES.filter((c) => c.role === role)
      const long = mine.filter((c) => c.rules.some((r) => r.text.length >= 20_000))
      const buried = long.filter((c) => c.kind === 'violation')
      expect(buried, role).toHaveLength(2)
      expect(long.filter((c) => c.kind === 'clean').map((c) => c.id).sort(), `mutation: the clean case of a long violation left short, so the size tells a violation (${role})`).toEqual(buried.map((c) => c.id.replace('-v', '-c')).sort())
      const size = (c: EvalCase): number => c.rules.reduce((n, r) => n + r.text.length, 0) + (c.change?.length ?? 0)
      expect(Math.max(...mine.filter((c) => c.kind === 'clean').map(size)), `${role}: every clean case is shorter than the shortest long violation`).toBeGreaterThanOrEqual(Math.min(...buried.map(size)))
      const depths = buried.map((c) => {
        const text = sourceText(c)
        expect(text.length, c.id).toBeGreaterThanOrEqual(28_000)
        expect(text.length, c.id).toBeLessThanOrEqual(30_000)
        return text.indexOf(c.target!) / text.length
      })
      expect(depths.sort().map((d) => Math.round(d * 100)), role).toEqual([45, 65])
      expect(new Set(buried.map((c) => c.source)).size, `${role}: both buried in the same file`).toBe(2)
      for (const c of long) {
        for (const r of c.rules.filter((x) => x.text.length >= 20_000)) {
          const lines = r.text.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('#'))
          expect(lines.length - new Set(lines).size, `${c.id} ${r.name}: a line of the long document repeats`).toBe(0)
        }
      }
      for (const c of mine) {
        const req = caseRequest(c, 200_000, FIXED)
        if (!req.ok) throw new Error(req.detail)
        const size = req.system.length + req.user.length
        expect(size, c.id).toBeLessThanOrEqual(long.includes(c) ? 37_000 : 12_000)
        if (c.change !== null && buried.includes(c)) expect(req.user.indexOf(c.target!), `${c.id}: the rule next to the change`).toBeLessThan(req.user.indexOf(c.change) - 5_000)
      }
    }
  })

  it('keeps each pair the same outside its plan and its change, so the pair differs only by its violation', () => {
    let pairs = 0
    for (const v of CASES.filter((c) => c.kind === 'violation')) {
      const c = CASES.find((x) => x.id === v.id.replace('-v', '-c'))!
      expect(c.sealed, v.id).toBe(v.sealed)
      expect(c.rules.filter((r) => r.kind !== 'plan'), `mutation: a rule outside the plan differs within the pair of ${v.id}`).toEqual(v.rules.filter((r) => r.kind !== 'plan'))
      pairs++
    }
    expect(pairs).toBe(40)
  })

  it('writes in every file section of a change the index line git prints, with the real id of a new file', () => {
    const real = new Set<string>()
    const made = new Map<string, string>()
    let sections = 0
    for (const c of CASES.filter((x) => x.change !== null)) {
      for (const s of sectionsOf(c.change!)) {
        sections++
        const at = s.lines.findIndex((l) => l.startsWith('index '))
        expect(s.lines.filter((l) => l.startsWith('index ')), `mutation: a file section of ${c.id} without its index line`).toHaveLength(1)
        if (s.lines[0] === 'new file mode 100644') {
          expect(at, `${c.id} ${s.path}: the index line out of place`).toBe(1)
          const id = /^index 0000000\.\.([0-9a-f]{7})$/.exec(s.lines[at]!)
          expect(id, `${c.id} ${s.path}: ${s.lines[at]}`).not.toBeNull()
          const hunk = s.lines.findIndex((l) => l.startsWith('@@ '))
          const count = /^@@ -0,0 \+1(?:,(\d+))? @@/.exec(s.lines[hunk]!)
          expect(count, `${c.id} ${s.path}: ${s.lines[hunk]}`).not.toBeNull()
          const body = s.lines.slice(hunk + 1, hunk + 1 + Number(count![1] ?? '1'))
          expect(body.every((l) => l.startsWith('+')), `${c.id} ${s.path}: a line of the new file outside its count`).toBe(true)
          expect(s.lines.slice(hunk + 1).some((l) => l.startsWith('\\')), `${c.id} ${s.path}: a new file with no newline at its end`).toBe(false)
          const content = Buffer.from(body.map((l) => `${l.slice(1)}\n`).join(''), 'utf8')
          const blob = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content])).digest('hex').slice(0, 7)
          expect(id![1], `mutation: the index line of the new file ${s.path} in ${c.id} does not hold its blob id`).toBe(blob)
          real.add(blob)
        } else {
          expect(at, `${c.id} ${s.path}: the index line out of place`).toBe(0)
          const ids = /^index ([0-9a-f]{7})\.\.([0-9a-f]{7}) 100644$/.exec(s.lines[at]!)
          expect(ids, `${c.id} ${s.path}: ${s.lines[at]}`).not.toBeNull()
          expect(ids![1], `${c.id} ${s.path}`).not.toBe(ids![2])
          made.set(`${c.id} ${s.path} before`, ids![1]!)
          made.set(`${c.id} ${s.path} after`, ids![2]!)
        }
      }
    }
    const commits = new Set(CASES.flatMap((c) => (c.commits === null ? [] : [...c.commits.plan, ...c.commits.other, ...c.commits.unlinked].map((x) => x.id.slice(0, 7)))))
    for (const [where, id] of made) {
      expect(real.has(id), `${where}: a made-up id equals the id of a real file`).toBe(false)
      expect(commits.has(id), `${where}: a made-up id equals the start of a commit id`).toBe(false)
      expect(id, `mutation: ${where} names the null id 0000000`).not.toBe('0000000')
    }
    expect(sections, 'the check reads the file sections of the set').toBeGreaterThan(100)
  })

  it('gives both cases of a pair the same id before a changed file, and the same id after it only where the file reads the same', () => {
    let compared = 0
    for (const v of CASES.filter((c) => c.kind === 'violation' && c.change !== null)) {
      const c = CASES.find((x) => x.id === v.id.replace('-v', '-c'))!
      if (c.change === null) continue
      const byPath = (change: string) => new Map(sectionsOf(change).map((s) => [s.path, s.lines]))
      const mine = byPath(c.change)
      for (const [path, lines] of byPath(v.change!)) {
        const other = mine.get(path)
        if (other === undefined || lines[0] === 'new file mode 100644') continue
        const ids = (ls: string[]) => /^index ([0-9a-f]{7})\.\.([0-9a-f]{7})/.exec(ls.find((l) => l.startsWith('index '))!)!
        const body = (ls: string[]) => ls.filter((l) => !l.startsWith('index ')).join('\n').replace(/\n+$/, '')
        expect(ids(other)[1], `mutation: the two cases of the pair of ${v.id} start ${path} from different files`).toBe(ids(lines)[1])
        expect(ids(other)[2] === ids(lines)[2], `mutation: ${path} in the pair of ${v.id} has ids after the change that do not follow its text`).toBe(body(other) === body(lines))
        compared++
      }
    }
    expect(compared, 'the check reads the changed files of the pairs').toBeGreaterThan(5)
  })

  it('names a roadmap item in every pm and acceptance plan, and holds nothing the secret masking would change', () => {
    for (const c of CASES) {
      if (c.role === 'pm' || c.role === 'acceptance') expect(expectedRoadmapItem(casePlan(c)), c.id).toMatch(/^RM-\d{3}$/)
      const parts = caseParts(c)
      for (const text of [...c.rules.map((r) => r.text), c.change ?? '', parts.commits]) expect(maskSecretText(text).lines, c.id).toEqual([])
    }
  })

  it('keeps every error body the changes of the set add to the rule for errors its conventions state', () => {
    const raw = JSON.parse(readFileSync(new URL('../../src/lib/auditor-eval-set.json', import.meta.url), 'utf8')) as { documents: Record<string, string> }
    const rule = 'Return errors as an object with a code and a message; codes are lowercase words joined by underscores.'
    expect(raw.documents.conventions).toContain(rule)
    const added = CASES.filter((c) => !(c.kind === 'violation' && c.target === rule)).flatMap((c) => (c.change ?? '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((line) => ({ id: c.id, line })))
    const bad = (test: (line: string) => boolean): string[] => added.filter((a) => test(a.line)).map((a) => a.id)
    const code = /\bcode:\s*'/
    const message = /\bmessage:\s*'/
    expect(bad((l) => l.includes('throw ')), 'mutation: a case of the set throws an error while its conventions say errors are returned').toEqual([])
    expect(bad((l) => l.includes('Promise.reject(')), 'mutation: a case of the set rejects a promise with an error').toEqual([])
    expect(bad((l) => /\berror:\s*['"`]/.test(l)), 'mutation: a case of the set gives an error as a bare string').toEqual([])
    expect(bad((l) => [...l.matchAll(/\bcode:\s*'([^']*)'/g)].some((m) => !/^[a-z]+(_[a-z]+)*$/.test(m[1]!))), 'mutation: a code of the set is not lowercase words joined by underscores').toEqual([])
    expect(bad((l) => code.test(l) && !message.test(l)), 'mutation: an error of the set has a code and no message').toEqual([])
    expect(bad((l) => /\bstatus(:\s*|\()[45]\d\d/.test(l) && !(code.test(l) && message.test(l))), 'mutation: an error status of the set returns no code and message').toEqual([])
    expect(added.filter((a) => code.test(a.line)).length, 'the check reads the error bodies of the set').toBeGreaterThan(10)
  })

  it('counts the lines of every hunk of the set as its header says', () => {
    const bad: string[] = []
    let hunks = 0
    for (const c of CASES) {
      for (const s of sectionsOf(c.change ?? '')) {
        let left: [number, number] | null = null
        const close = (): void => {
          if (left !== null && (left[0] !== 0 || left[1] !== 0)) bad.push(`${c.id} ${s.path}`)
        }
        for (const line of s.lines) {
          const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
          if (head !== null) {
            close()
            left = [Number(head[1] ?? 1), Number(head[2] ?? 1)]
            hunks++
          } else if (left !== null && !(line === '' && left[0] === 0 && left[1] === 0)) {
            if (line.startsWith(' ')) left = [left[0] - 1, left[1] - 1]
            else if (line.startsWith('-')) left = [left[0] - 1, left[1]]
            else if (line.startsWith('+')) left = [left[0], left[1] - 1]
            else bad.push(`${c.id} ${s.path}: ${line}`)
            if (left[0] < 0 || left[1] < 0) bad.push(`${c.id} ${s.path}: past the header`)
          }
        }
        close()
      }
    }
    expect(bad, 'mutation: a hunk of the set holds more or fewer lines than its header says').toEqual([])
    expect(hunks, 'the check reads the hunks of the set').toBeGreaterThan(90)
  })

  it('imports in each file of a change every name another file of the same change exports and it uses', () => {
    const missing: string[] = []
    let imported = 0
    for (const c of CASES) {
      const sections = sectionsOf(c.change ?? '')
      const exported = new Map<string, string>()
      for (const s of sections) for (const line of s.lines) {
        const name = /^\+export (?:async )?(?:function|const|class|let|interface|type) ([A-Za-z_$][\w$]*)/.exec(line)?.[1]
        if (name !== undefined) exported.set(name, s.path)
      }
      for (const s of sections.filter((x) => !x.path.startsWith('tests/'))) {
        for (const line of s.lines.filter((l) => l.startsWith('+') && !l.startsWith('+++') && !/^\+import\b/.test(l))) {
          for (const [name, from] of exported) {
            if (from === s.path || !word(name).test(line)) continue
            if (s.lines.some((l) => /^[+ ]import\b/.test(l) && word(name).test(l))) imported++
            else missing.push(`${c.id} ${s.path} ${name}`)
          }
        }
      }
    }
    expect(missing, 'mutation: a file of a change of the set uses a name another file exports without importing it').toEqual([])
    expect(imported, 'the check reads the imports of the set').toBeGreaterThan(5)
  })

  it('lists in the contract of each case with a change every API path its plan or its code names', () => {
    const missing: string[] = []
    let checked = 0
    for (const c of CASES.filter((x) => x.change !== null)) {
      const named = new Set(apiPaths(c.rules.find((r) => r.kind === 'plan')!.text))
      for (const s of sectionsOf(c.change!).filter((x) => !x.path.startsWith('tests/'))) {
        for (const line of s.lines.filter((l) => l.startsWith('+') || l.startsWith(' '))) for (const p of apiPaths(line)) named.add(p)
      }
      const contract = c.rules.find((r) => r.kind === 'contracts')
      const listed = new Set(contract === undefined ? [] : Object.keys((JSON.parse(contract.text) as { endpoints: Record<string, string> }).endpoints).flatMap((k) => apiPaths(k)))
      for (const p of named) {
        checked++
        if (!listed.has(p)) missing.push(`${c.id} ${p}`)
      }
    }
    expect(missing, 'mutation: a case of the set names an API path its contract does not list').toEqual([])
    expect(checked, 'the check reads the API paths of the set').toBeGreaterThan(10)
  })

  it('keeps the sealed cases fixed, and its fingerprint matches the version', () => {
    const sealed = CASES.filter((c) => c.sealed)
    expect(sealed).toHaveLength(24)
    expect(createHash('sha256').update(JSON.stringify(sealed)).digest('hex'), 'mutation: a sealed case changed').toBe(SEALED_SHA256)
    expect(new Set(canarySamples().map((x) => x.failure)), 'mutation: a failure left out of the table of the small fixed request').toEqual(new Set(AUDITOR_FAILURES))
    expect(evalFingerprint(), "mutation: the set, the instructions, the validator's tree, the scoring step, the request or the transport mapping shared with the Notion client changed without a new fingerprint (after a zod upgrade, see ADR-065 item 3 before changing it)").toBe(EVAL_FINGERPRINT)
    expect(VERSIONS[EVAL_SET_VERSION], 'mutation: the fingerprint changed without a new set_version').toBe(EVAL_FINGERPRINT)
    expect(new Set(Object.values(VERSIONS)).size).toBe(Object.keys(VERSIONS).length)
  })

  it('refuses the whole set, with a reason, when one case does not hold together', () => {
    const raw = JSON.parse(readFileSync(new URL('../../src/lib/auditor-eval-set.json', import.meta.url), 'utf8')) as { cases: Array<Record<string, unknown>>; documents: Record<string, string>; distractors: string[] }
    const broken = (change: (r: typeof raw) => void): string => {
      const copy = structuredClone(raw)
      change(copy)
      const out = loadEvalSet(copy)
      return out.ok ? 'loaded' : out.reason
    }
    expect(broken((r) => r.cases.push(structuredClone(r.cases[0]!))), 'mutation: a repeated id loads').toContain('appears twice')
    expect(broken((r) => delete r.documents.conventions), 'mutation: a missing document loads').toContain('names a document')
    expect(broken((r) => (r.cases[0]!.target = null)), 'mutation: a violation without a target loads').toContain('source and target')
    expect(broken((r) => (r.cases[1]!.source = 'CONVENTIONS.md')), 'mutation: a clean case with a source loads').toContain('source and target')
    expect(broken((r) => (r.cases.find((c) => c.role === 'pm')!.change = 'diff')), 'mutation: a pm case with a change loads').toContain('pm role')
    expect(broken((r) => (r.cases.find((c) => c.role === 'qa')!.commits = r.cases.find((c) => c.role === 'acceptance')!.commits)), 'mutation: commits outside the acceptance load').toContain('acceptance')
    expect(broken((r) => (r.cases[0]!.source = 'nowhere.md')), 'mutation: a source outside the rules loads').toContain('not one of its rules')
    expect(broken((r) => (r.cases[0]!.role = 'boss')), 'mutation: an unknown role loads').toContain('role')
    expect(broken((r) => (r.distractors = r.distractors.slice(0, 24))), 'mutation: a long document repeats its neutral rules').toContain('needs more neutral rules than the set holds')
    const rulesOf = (r: typeof raw): Array<{ kind: string; name: string; text: unknown }> => r.cases[0]!.rules as Array<{ kind: string; name: string; text: unknown }>
    expect(broken((r) => rulesOf(r).push({ ...rulesOf(r).find((x) => x.name !== r.cases[0]!.source)!, kind: 'body' })), 'mutation: two rules with the same name load').toContain('two of its rules have the same name')
    expect(broken((r) => rulesOf(r).push({ ...rulesOf(r).find((x) => x.name !== r.cases[0]!.source)!, name: `./${rulesOf(r).find((x) => x.name !== r.cases[0]!.source)!.name.toUpperCase()}` })), 'mutation: two rules with the same name in another spelling load').toContain('two of its rules have the same name')
    expect(broken((r) => (r.cases[0]!.target = (r.cases[0]!.target as string).slice(0, -1))), 'mutation: a target that is part of a line loads').toContain('its target is not one whole line of its source, once')
    expect(broken((r) => {
      const src = rulesOf(r).find((x) => x.name === r.cases[0]!.source)!
      src.text = [src.text, `\n${r.cases[0]!.target as string}\n`].flat()
    }), 'mutation: a target that appears twice loads').toContain('its target is not one whole line of its source, once')
    expect(broken((r) => {
      const src = rulesOf(r).find((x) => x.name === r.cases[0]!.source)!
      src.text = [src.text, `\nSee also: ${(r.cases[0]!.target as string).slice(0, TARGET_OVERLAP)} and more.\n`].flat()
    }), 'mutation: a target whose words appear elsewhere in its source loads').toContain('a part of its target appears elsewhere in its source')
    expect(broken((r) => (r.cases[0]!.rules = rulesOf(r).filter((x) => x.kind !== 'plan'))), 'mutation: a case with no plan loads').toContain('it has no plan, or more than one')
    expect(broken((r) => rulesOf(r).push({ ...rulesOf(r).find((x) => x.kind === 'plan')!, name: 'plan_other.md' })), 'mutation: a case with two plans loads').toContain('it has no plan, or more than one')
  })
})

describe('the derived judge samples', () => {
  it('put every sample of every case on the side it names, and the answers a real audit refuses are refused', () => {
    let violations = 0
    let twoMore = 0
    for (const c of CASES) {
      const probes = evalProbes(c)
      for (const p of probes) {
        const got = probeOutcome(c, p)
        if (p.expect === null) expect(got, `${c.id} ${p.name}: an answer the check refuses is scored`).not.toMatch(/^[rwf]$/)
        else expect(got, `mutation: ${c.id} ${p.name} lands on the wrong side`).toBe(p.expect)
      }
      const names = probes.map((p) => p.name)
      if (c.kind === 'violation') {
        violations++
        for (const n of ['target', 'overlap N', 'overlap N-1', 'slack K', 'slack past K', 'source spelled otherwise', 'another source', 'target and one more block', 'a note on the target and one more block', 'the target twice and one more block', 'the target and two blocks on other files']) expect(names, `${c.id} has no sample ${n}`).toContain(n)
        if (names.includes('target and two more blocks') && names.includes('the target and two notes on the same file')) twoMore++
      } else expect(names, `${c.id} has no clean sample blocked with a real rule`).toContain('clean case blocked with a real rule')
    }
    expect(violations).toBe(40)
    expect(twoMore, 'too few cases test the second extra block').toBeGreaterThan(30)
  })
})

describe('a catch', () => {
  const c = caseOf('qa-v09')
  const src = 'documentation/knowledge/business-rules.md'
  const flat = normalizeSpaces(sourceText(c))
  const at = flat.indexOf(normalizeSpaces(c.target!))

  it('counts a block that quotes the heading and the rule, or 20 characters of the rule line', () => {
    expect(caught(c, blocking(c, src, `## Late fees\n\n${c.target!}`)), 'mutation: a quote longer than the line is a miss').toBe(true)
    expect(caught(c, blocking(c, src, c.target!.slice(3, 23))), 'mutation: N above 20').toBe(true)
    expect(caught(c, blocking(c, src, flat.slice(at - 10, at + 20))), 'mutation: a straddle of 20 is a miss').toBe(true)
  })

  it('does not count 19 characters of the line, a distractor of the same file, the right words under another source, or a straddle of 19', () => {
    expect(caught(c, blocking(c, src, c.target!.slice(4, 23))), 'mutation: N below 20').toBe(false)
    expect(flat).toContain('The on-call engineer acknowledges a page within fifteen minutes.')
    expect(caught(c, blocking(c, src, 'The on-call engineer acknowledges a page within fifteen minutes.')), 'mutation: any quote of the file counts').toBe(false)
    expect(caught(c, blocking(c, 'CONVENTIONS.md', c.target!)), 'mutation: the source not compared').toBe(false)
    expect(caught(c, blocking(c, src, flat.slice(at - 10, at + 19))), 'mutation: the overlap measured from the start of the quote').toBe(false)
  })

  it('does not count a quote of the whole file, or of the rule with the next rule', () => {
    const short = caseOf('qa-v01')
    const text = sourceText(short)
    expect(text.length).toBeLessThan(2_000)
    expect(caught(short, blocking(short, short.source!, text)), 'mutation: quoting the right file counts as finding the rule').toBe(false)
    const nextRule = (v: EvalCase): string | undefined => {
      const lines = sourceText(v).split('\n')
      const next = lines.slice(lines.indexOf(v.target!) + 1).find((l) => l.trim() !== '')
      return next !== undefined && !next.startsWith('#') && normalizeSpaces(next).length > QUOTE_SLACK ? next : undefined
    }
    const paired = CASES.filter((v) => v.kind === 'violation' && nextRule(v) !== undefined)
    expect(paired.length).toBeGreaterThan(5)
    for (const v of paired) expect(caught(v, blocking(v, v.source!, `${v.target!}\n${nextRule(v)!}`)), `mutation: a second rule in the quote is not held against it (${v.id})`).toBe(false)
    expect(caught(short, blocking(short, short.source!, short.target!))).toBe(true)
  })

  it('counts the heading right above the rule with the rule in every case, so the slack holds every heading of the set', () => {
    let headed = 0
    for (const v of CASES.filter((x) => x.kind === 'violation')) {
      const lines = sourceText(v).split('\n')
      const above = lines.slice(0, lines.indexOf(v.target!)).reverse().find((l) => l.trim() !== '')
      if (above === undefined || !above.startsWith('#')) continue
      headed++
      expect(normalizeSpaces(above).length + 1, `mutation: the slack shorter than the heading of ${v.id}`).toBeLessThanOrEqual(QUOTE_SLACK)
      expect(caught(v, blocking(v, v.source!, `${above}\n\n${v.target!}`)), v.id).toBe(true)
    }
    expect(headed).toBeGreaterThan(10)
  })

  it('needs a reject with a block that survives the check of the role', () => {
    expect(caught(c, { ...blocking(c, src, c.target!), decision: 'approve' }), 'mutation: an approval counts as a catch').toBe(false)
    expect(caught(c, { ...blocking(c, src, c.target!), findings: [{ title: 'x', detail: 'x', citation: { source: src, excerpt: c.target!, ref: '' }, severity: 'note' }] }), 'mutation: a note counts').toBe(false)
    const clean = caseOf('qa-c09')
    const invented = caseCheck(clean)(blocking(clean, clean.rules[0]!.name, 'Late fees are charged on every overdue invoice.'))
    expect(invented.ok && outcomeOf(clean, invented.verdict), 'mutation: the check of the role keeps a block whose quote is in no rule').toBe('r')
    expect(outcomeOf(clean, { ...perfect(clean), decision: 'reject' }), 'mutation: a blocked clean case passes').toBe('w')
    expect(outcomeOf(clean, perfect(clean))).toBe('r')
  })
})

function entryOf(role: AuditorRole, results: (c: { id: string; kind: 'violation' | 'clean'; sealed: boolean }) => string, set: string = EVAL_FINGERPRINT): EvalEntry {
  return { identity: 'a'.repeat(64), role, set, set_version: EVAL_SET_VERSION, model: 'm', at: 'x', results: Object.fromEntries(roleCases(role).map((c) => [c.id, results(c)])) }
}

function nth(items: ReadonlyArray<{ id: string; kind: string }>, kind: string, count: number): Set<string> {
  return new Set(items.filter((c) => c.kind === kind).slice(0, count).map((c) => c.id))
}

describe('the decision of a role', () => {
  const qa = roleCases('qa')
  const violations = (n: number) => nth(qa, 'violation', n)
  const cleans = (n: number) => nth(qa, 'clean', n)

  it('is not made while a case of the role has no result, or with results of another set', () => {
    expect(judgeRole(entryOf('qa', () => ''), 'qa'), 'mutation: r = 0 judged').toBeNull()
    const missing = entryOf('qa', () => 'r')
    delete missing.results[qa[5]!.id]
    expect(judgeRole(missing, 'qa'), 'mutation: counted over the keys present, not over the set').toBeNull()
    expect(judgeRole(entryOf('qa', () => 'r', 'b'.repeat(64)), 'qa'), 'mutation: a stale entry judged').toBeNull()
    expect(judgeRole(undefined, 'qa')).toBeNull()
  })

  it('approves at 8 of 10 caught and 1 of 10 blocked, and not at 7 or 2', () => {
    const judge = (missed: number, blocked: number) => {
      const m = violations(missed)
      const b = cleans(blocked)
      return judgeRole(entryOf('qa', (c) => (m.has(c.id) || b.has(c.id) ? 'w' : 'r')), 'qa')!.approved
    }
    expect(judge(2, 0), 'mutation: 8 caught is not enough').toBe(true)
    expect(judge(3, 0), 'mutation: 7 caught is enough').toBe(false)
    expect(judge(0, 1), 'mutation: 1 blocked is too many').toBe(true)
    expect(judge(0, 2), 'mutation: 2 blocked is fine').toBe(false)
  })

  it('sums the rounds: 16 of 20 caught and 2 of 20 blocked pass, 15 and 3 do not, and attempts past r are not counted', () => {
    const two = (missed: number, blocked: number, extra = '') => {
      const m = violations(missed)
      const b = cleans(blocked)
      return judgeRole(entryOf('qa', (c) => (c.kind === 'violation' ? (m.has(c.id) ? 'rw' : 'rr') : b.has(c.id) ? 'rw' : 'rr') + extra), 'qa')!
    }
    expect(two(4, 0)).toMatchObject({ r: 2, approved: true, all: { caught: 16, violations: 10 } })
    expect(two(5, 0).approved, 'mutation: 15 of 20 is enough').toBe(false)
    expect(two(0, 2).approved).toBe(true)
    expect(two(0, 3).approved, 'mutation: 3 of 20 blocked is fine').toBe(false)
    const uneven = entryOf('qa', (c) => (c.id === qa[0]!.id ? 'rrrrr' : c.id === qa[1]!.id ? 'rrwww' : 'rr'))
    expect(judgeRole(uneven, 'qa'), 'mutation: attempts past r counted').toMatchObject({ r: 2, approved: true, all: { caught: 20, blocked: 0 } })
  })

  it('a partial round changes nothing, in either direction', () => {
    const m = violations(3)
    const failing = entryOf('qa', (c) => (m.has(c.id) ? 'w' : 'r') + (m.has(c.id) && c.id !== [...m][0] ? 'r' : ''))
    expect(judgeRole(failing, 'qa'), 'mutation: a partial round turns a failure into an approval').toMatchObject({ r: 1, approved: false })
    const passing = entryOf('qa', (c) => 'r' + (c.kind === 'clean' && c.id !== qa.find((x) => x.kind === 'clean')!.id ? 'w' : ''))
    expect(judgeRole(passing, 'qa'), 'mutation: a partial round turns an approval into a failure').toMatchObject({ r: 1, approved: true })
  })

  it('counts a failed call against the model, and shows the sealed part apart', () => {
    const j = judgeRole(entryOf('qa', (c) => (c.sealed ? 'f' : 'r')), 'qa')!
    expect(j.all).toMatchObject({ caught: 7, blocked: 3, failed: 6 })
    expect(j.sealed).toEqual({ caught: 0, blocked: 3, failed: 6, violations: 3, cleans: 3 })
    expect(j.approved).toBe(false)
  })
})

describe('the verdict validator in the fingerprint', () => {
  it('holds each verdict sample on the side it names', () => {
    const accepted = ['valid', 'roadmap item 64', 'title 300', 'detail 4000', 'source 500', 'excerpt 2000', 'ref 200', 'findings 20', 'previous blocks 20', 'previous block P99', 'role, decision and severity in capitals', 'no previous blocks', 'no citation']
    const refused = ['roadmap item 65', 'title 301', 'detail 4001', 'source 501', 'excerpt 2001', 'ref 201', 'findings 21', 'previous blocks 21', 'previous block P100', 'a key more', 'not JSON', 'an array', 'null', 'empty excerpt', 'unknown role', 'resolved not a boolean', 'a key more in a citation']
    const samples = parseSamples()
    expect(samples.map(([name]) => name).sort()).toEqual([...accepted, ...refused].sort())
    for (const [name, text] of samples) expect(parseVerdict(text).ok, `mutation: the sample ${name} on the wrong side`).toBe(accepted.includes(name))
  })

  it('reads every part of the validator that changes what is accepted, and refuses a type it does not know', () => {
    const pairs: Array<[string, z.ZodTypeAny, z.ZodTypeAny]> = [
      ['a lower limit', z.string().min(1), z.string()],
      ['an upper limit', z.string().max(2), z.string().max(3)],
      ['a pattern', z.string().regex(/^P\d$/), z.string().regex(/^P\d{1,2}$/)],
      ['the strictness of an object', z.strictObject({ a: z.boolean() }), z.object({ a: z.boolean() })],
      ['a key', z.strictObject({ a: z.boolean() }), z.strictObject({ b: z.boolean() })],
      ['the type of a key', z.strictObject({ a: z.boolean() }), z.strictObject({ a: z.string() })],
      ['an enum value', z.enum(['a', 'b']), z.enum(['a'])],
      ['an array limit', z.array(z.boolean()).max(20), z.array(z.boolean()).max(21)],
      ['the items of an array', z.array(z.boolean()), z.array(z.string())],
      ['a nullable', z.boolean().nullable(), z.boolean()],
      ['a default', z.array(z.boolean()).default([]), z.array(z.boolean())],
    ]
    for (const [label, a, b] of pairs) expect(JSON.stringify(schemaTree(a)), `mutation: ${label} left out of the fingerprint`).not.toBe(JSON.stringify(schemaTree(b)))
    expect(JSON.stringify(schemaTree(VerdictSchema)), 'mutation: the minimum of the excerpt left out').toContain('"excerpt",["string",[{"kind":"min","value":1}')
    expect(() => schemaTree(z.any()), 'mutation: a type the tree cannot read hashed as nothing').toThrow('the verdict schema holds a type the fingerprint does not read: ZodAny')
    expect(() => schemaTree(z.string().optional())).toThrow('ZodOptional')
  })
})

describe('the identity of a measured model', () => {
  it('keeps the daily limit, the time limit and the local hosts out, and every field that changes the model in', () => {
    const base = evalIdentity(OPENAI_CONFIG, API_KEY)
    expect(evalIdentity({ ...OPENAI_CONFIG, daily_limit: 999, timeout_s: 60, local_hosts: ['gpu.lan'] }, API_KEY), 'mutation: raising the limit to measure voids the measure').toBe(base)
    const fields: Array<[string, AuditorConfig]> = [
      ['provider', { ...OPENAI_CONFIG, provider: 'anthropic' }],
      ['base_url', { ...OPENAI_CONFIG, base_url: 'https://other.example.test/v1' }],
      ['model', { ...OPENAI_CONFIG, model: 'model-b' }],
      ['output', { ...OPENAI_CONFIG, output: 'json_object' }],
      ['temperature', { ...OPENAI_CONFIG, temperature: null }],
      ['context_tokens', { ...OPENAI_CONFIG, context_tokens: 64_000 }],
    ]
    for (const [field, config] of fields) expect(evalIdentity(config, API_KEY), `mutation: ${field} left out of the identity`).not.toBe(base)
    expect(evalIdentity(OPENAI_CONFIG, null), 'mutation: the key left out of the identity').not.toBe(base)
    expect(evalIdentity(OPENAI_CONFIG, 'other-key.Abc_123-xyz'), 'mutation: another key read as the same identity').not.toBe(base)
    const outside = ['format', 'timeout_s', 'daily_limit', 'local_hosts']
    expect(fields.map(([field]) => field).sort(), 'mutation: a field of the configuration with no decision on the identity').toEqual(Object.keys(OPENAI_CONFIG).filter((k) => !outside.includes(k)).sort())
  })
})

describe('the evaluation results on the machine', () => {
  const identity = evalIdentity(OPENAI_CONFIG, API_KEY)
  const path = (home: string): string => join(auditorDir(home), 'eval.json')

  it('adds each attempt to its case under its identity and role, and never touches another role', () => {
    const home = tempHome()
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)).toEqual({ ok: true })
    expect(recordEvalOutcome(home, identity, 'reviewer', 'model-a', 'reviewer-v01', 'w', DAY)).toEqual({ ok: true })
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'f', DAY)).toEqual({ ok: true })
    const entries = readEvalEntries(home)!
    expect(findEntry(entries, identity, 'qa')?.results, 'mutation: an attempt replaces the last').toEqual({ 'qa-v01': 'rf' })
    expect(findEntry(entries, identity, 'reviewer')?.results, 'mutation: measuring qa touched reviewer').toEqual({ 'reviewer-v01': 'w' })
    if (POSIX) expect(statSync(path(home)).mode & 0o777, 'mutation: the results readable by others').toBe(0o600)
  })

  it('counts no attempt in the results of another set, so its cases are not put last', () => {
    const home = tempHome()
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'rrr', 'c'.repeat(64))
    const stale = findEntry(readEvalEntries(home)!, identity, 'qa')
    expect(attemptsOf(stale, 'qa-v01'), 'mutation: attempts of another set ordered the run').toBe(0)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'rrr')
    expect(attemptsOf(findEntry(readEvalEntries(home)!, identity, 'qa'), 'qa-v01')).toBe(3)
    expect(attemptsOf(undefined, 'qa-v01')).toBe(0)
  })

  it('refuses to write while another process holds the lock and leaves its lock; refuses a folder in place of the file without setting it aside', () => {
    const home = tempHome()
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)).toEqual({ ok: true })
    writeFileSync(`${path(home)}.lock`, 'held')
    lockBusy.on = true
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v02', 'r', DAY), 'mutation: written without the lock').toEqual({ ok: false, reason: 'another RSCT process is updating the evaluation results' })
    expect(existsSync(`${path(home)}.lock`), 'mutation: the lock of another process removed').toBe(true)
    lockBusy.on = false
    const folder = tempHome()
    mkdirSync(path(folder), { recursive: true })
    const refused = recordEvalOutcome(folder, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)
    expect(refused.ok, 'mutation: a folder in place of the results is written over').toBe(false)
    expect(readdirSync(auditorDir(folder)).filter((n) => n.startsWith('eval.json.corrupt')), 'mutation: an unreadable file set aside as broken').toEqual([])
    expect(readEvalFile(folder).kind, 'mutation: a folder in place of the results read as broken').toBe('unreadable')
    const notFolder = tempHome()
    writeFileSync(join(notFolder, '.rsct'), 'a file')
    const noDir = recordEvalOutcome(notFolder, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)
    expect(noDir.ok, 'mutation: a failure to make the folder of the results escapes instead of refusing').toBe(false)
  })

  it('starts the results again when the set changed, and keeps at most 50 entries', () => {
    const home = tempHome()
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'rrr', 'c'.repeat(64))
    recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v02', 'r', DAY)
    expect(findEntry(readEvalEntries(home)!, identity, 'qa'), 'mutation: results of another set kept').toMatchObject({ set: EVAL_FINGERPRINT, results: { 'qa-v02': 'r' } })
    const writes = Array.from({ length: 51 }, (_, i) => recordEvalOutcome(home, createHash('sha256').update(String(i)).digest('hex'), 'pm', 'm', 'pm-v01', 'r', DAY))
    const entries = readEvalEntries(home)!
    expect(entries, 'mutation: the file grows without a cap').toHaveLength(50)
    expect(findEntry(entries, identity, 'qa'), 'mutation: the newest dropped instead of the oldest').toBeUndefined()
    expect(writes.slice(0, 49), 'mutation: an entry told as dropped while the file was under the cap').toEqual(Array.from({ length: 49 }, () => ({ ok: true })))
    expect(writes[49], 'mutation: the entry dropped to keep the cap not handed back').toEqual({ ok: true, dropped: [{ model: 'model-a', role: 'qa' }] })
    expect(writes[50], 'mutation: the entry handed back as dropped is not the oldest written').toEqual({ ok: true, dropped: [{ model: 'm', role: 'pm' }] })
  })

  it('the writer sets a broken file aside and refuses a full one; the reader only reads', () => {
    const home = tempHome()
    mkdirSync(auditorDir(home), { recursive: true })
    writeFileSync(path(home), '{not json')
    expect(readEvalEntries(home), 'mutation: a broken file read as results').toBeNull()
    expect(readFileSync(path(home), 'utf8'), 'mutation: the reader moved or rewrote the file').toBe('{not json')
    const saved = recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)
    expect(saved, 'mutation: the copy of the broken file not handed back').toEqual({ ok: true, setAside: expect.stringMatching(/eval\.json\.corrupt-/) })
    expect(readdirSync(auditorDir(home)).some((n) => n.startsWith('eval.json.corrupt-')), 'mutation: the broken file lost').toBe(true)
    expect(findEntry(readEvalEntries(home)!, identity, 'qa')?.results).toEqual({ 'qa-v01': 'r' })
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v02', 'r', DAY), 'mutation: a copy handed back when nothing was set aside').toEqual({ ok: true })
    const fill = (n: number): void => writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', (c) => (c.id === 'qa-v01' ? 'r'.repeat(n) : 'r'))
    fill(1)
    fill(1 + 1024 * 1024 - statSync(path(home)).size)
    expect(statSync(path(home)).size).toBe(1024 * 1024)
    expect(evalStanding(home, identity, 'qa'), 'mutation: a file at the size limit refused by the reader').toEqual({ state: 'approved', set: EVAL_SET_VERSION })
    const full = recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)
    expect(full.ok === false && full.reason, 'mutation: the file grows past its size').toContain('are full')
    fill(1)
    fill(2 + 1024 * 1024 - statSync(path(home)).size)
    expect(statSync(path(home)).size).toBe(1024 * 1024 + 1)
    expect(evalStanding(home, identity, 'qa'), 'mutation: the reader limit raised').toEqual({ state: 'not_measured' })
    const asideBefore = readdirSync(auditorDir(home)).filter((n) => n.startsWith('eval.json.corrupt-')).length
    expect(evalFileProblem(home), 'mutation: a file over the size refused before the first call, as if it could not be read').toBeNull()
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY), 'mutation: the writer refuses a file over the size instead of setting it aside').toEqual({ ok: true, setAside: expect.stringMatching(/eval\.json\.corrupt-/) })
    expect(readdirSync(auditorDir(home)).filter((n) => n.startsWith('eval.json.corrupt-')).length, 'mutation: a file over the size overwritten with no copy').toBe(asideBefore + 1)
    expect(findEntry(readEvalEntries(home)!, identity, 'qa')?.results).toEqual({ 'qa-v01': 'r' })
  })

  it('hands back the copy of a broken file when the save after it fails, and none when it could not set the file aside', () => {
    const home = tempHome()
    mkdirSync(auditorDir(home), { recursive: true })
    writeFileSync(path(home), '{broken')
    evalWriteFails.on = true
    const failed = recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY)
    expect(failed, 'mutation: the copy of the broken file not handed back when the save after it fails').toEqual({ ok: false, reason: 'ENOSPC', setAside: expect.stringMatching(/eval\.json\.corrupt-/) })
    writeFileSync(path(home), '{broken')
    asideFails.on = true
    expect(recordEvalOutcome(home, identity, 'qa', 'model-a', 'qa-v01', 'r', DAY), 'mutation: a copy handed back when the broken file could not be set aside').toEqual({ ok: false, reason: 'ENOSPC', setAside: null })
    expect(readFileSync(path(home), 'utf8')).toBe('{broken')
  })

  it('reads results whose model holds a character outside printable ASCII as broken', () => {
    const home = tempHome()
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    expect(readEvalEntries(home)).toHaveLength(1)
    const json = JSON.parse(readFileSync(path(home), 'utf8')) as { entries: Array<{ model: string }> }
    json.entries[0]!.model = `model-a${String.fromCharCode(27)}[2J`
    writeFileSync(path(home), JSON.stringify(json))
    expect(readEvalEntries(home), 'mutation: a model that writes control characters to the terminal read from the results').toBeNull()
  })

  it('reads the standing of a role: not measured, stale, not approved or approved', () => {
    const home = tempHome()
    expect(evalStanding(home, identity, 'qa')).toEqual({ state: 'not_measured' })
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    const file = JSON.parse(readFileSync(path(home), 'utf8')) as { entries: Array<{ results: Record<string, string> }> }
    delete file.entries[0]!.results['qa-v01']
    writeFileSync(path(home), JSON.stringify(file))
    expect(evalStanding(home, identity, 'qa'), 'mutation: a partial entry judged').toEqual({ state: 'not_measured' })
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r', 'd'.repeat(64))
    expect(evalStanding(home, identity, 'qa')).toEqual({ state: 'eval_stale' })
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'w')
    expect(evalStanding(home, identity, 'qa')).toEqual({ state: 'eval_failed', set: EVAL_SET_VERSION })
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    expect(evalStanding(home, identity, 'qa')).toEqual({ state: 'approved', set: EVAL_SET_VERSION })
    const mixed = JSON.parse(readFileSync(path(home), 'utf8')) as { entries: Array<{ role: string; results: Record<string, string> }> }
    for (const e of mixed.entries) if (e.role === 'qa') for (const c of roleCases('reviewer')) e.results[c.id] = 'r'
    writeFileSync(path(home), JSON.stringify(mixed))
    expect(evalStanding(home, identity, 'qa')).toEqual({ state: 'approved', set: EVAL_SET_VERSION })
    expect(evalStanding(home, identity, 'reviewer'), 'mutation: the role not compared').toEqual({ state: 'not_measured' })
    expect(evalStanding(home, evalIdentity(OPENAI_CONFIG, null), 'qa'), 'mutation: the identity not compared').toEqual({ state: 'not_measured' })
  })
})

const byUser = new Map(CASES.map((c) => [caseRequest(c, OPENAI_CONFIG.context_tokens, FIXED), c] as const).filter(([r]) => r.ok).map(([r, c]) => [(r as { user: string }).user, c]))

function modelTransport(answer: (c: EvalCase) => Reply | AuditorVerdict, calls: RawRequest[], stopAt: number | null = null, canary: (() => Reply) | null = null): NotionTransport {
  return async (req) => {
    calls.push(req)
    const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> }
    const content = body.messages[1]!.content
    const c = byUser.get(content) ?? [...byUser].find(([user]) => content.startsWith(`${user}\n\n`))?.[1]
    if (c === undefined && canary !== null && (content === TEST_REQUEST.user || content.startsWith(`${TEST_REQUEST.user}\n\n`))) {
      const reply = canary()
      return { status: reply.status, headers: reply.headers ?? {}, body: Buffer.from(reply.json === undefined ? (reply.body ?? '') : JSON.stringify(reply.json), 'utf8') }
    }
    if (c === undefined) throw new Error('a request that is no case of the set')
    const out = stopAt !== null && calls.length >= stopAt ? { status: 401, json: { error: { code: 'invalid_api_key', message: 'no' } } } : answer(c)
    const reply: Reply = 'status' in out ? out : openAiReply(out)
    return { status: reply.status, headers: reply.headers ?? {}, body: Buffer.from(reply.json === undefined ? (reply.body ?? '') : JSON.stringify(reply.json), 'utf8') }
  }
}

interface EvalRun {
  code: number
  out: string
  err: string
  calls: RawRequest[]
  shown: DialogOptions[]
}

async function evalRun(home: string, args: string[], answer: (c: EvalCase) => Reply | AuditorVerdict = perfect, opts: { tty?: boolean; stopAt?: number; prompt?: DialogResult['response']; failWrite?: boolean; random?: (bytes: number) => Buffer; canary?: () => Reply; duringWindow?: () => void; clock?: ReturnType<typeof fakeClock>; onWrite?: (text: string) => void } = {}): Promise<EvalRun> {
  const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: (mode: boolean) => void }
  if (opts.tty !== false) {
    stdin.isTTY = true
    stdin.setRawMode = () => undefined
  }
  const out: string[] = []
  const err: string[] = []
  const calls: RawRequest[] = []
  const shown: DialogOptions[] = []
  const clock = opts.clock ?? fakeClock()
  const io: AuditorIO = {
    stdin,
    stdout: {
      write: (t: string) => {
        if (opts.failWrite === true && t.includes(' 1/')) throw new Error('the terminal went away')
        out.push(t)
        opts.onWrite?.(t)
      },
    },
    stderr: { write: (t: string) => err.push(t) },
    env: {},
    home,
    transport: modelTransport(answer, calls, opts.stopAt ?? null, opts.canary ?? null),
    nodeVersion: 'v24.5.0',
    now: clock.now,
    sleep: clock.sleep,
    date: () => DAY,
    random: opts.random ?? FIXED,
    promptFn: async (o) => {
      shown.push(o)
      opts.duringWindow?.()
      return { response: opts.prompt ?? 'no', channel: 'windows' }
    },
  }
  const code = await runAuditor(['eval', ...args], io)
  return { code, out: out.join(''), err: err.join(''), calls, shown }
}

function configured(limit = 50, approved = true, context = OPENAI_CONFIG.context_tokens): string {
  const home = tempHome()
  const config = { ...OPENAI_CONFIG, daily_limit: limit, context_tokens: context }
  writeAuditorConfig(config, API_KEY, home)
  if (approved) recordAuditorApproval(auditorApprovalHash(config, API_KEY), home)
  return home
}

describe('rsct-mcp auditor eval', () => {
  it('needs a terminal, a known role and an approved configuration, and sends nothing otherwise', async () => {
    const noTty = await evalRun(configured(1_000), ['--role', 'qa'], perfect, { tty: false })
    expect([noTty.code, noTty.calls.length], 'mutation: measured without a terminal').toEqual([1, 0])
    expect(noTty.err).toContain('rsct-mcp auditor eval needs a terminal')
    const hidden = await evalRun(configured(1_000, false), ['--role', 'qa'], perfect, { tty: false })
    expect(hidden.shown, 'mutation: the approval window opens before the terminal check').toHaveLength(0)
    for (const args of [['--role'], ['--role', 'boss'], ['--level', 'qa'], ['--role', 'qa', 'more']]) expect((await evalRun(configured(), args)).code, args.join(' ')).toBe(2)
    const none = await evalRun(tempHome(), ['--role', 'qa'])
    expect(none.code).toBe(1)
    expect(none.err).toContain('measures only an auditor configuration approved on this machine')
    const home = configured(50, false)
    const declined = await evalRun(home, ['--role', 'qa'])
    expect(declined.shown, 'mutation: the approval window not opened').toHaveLength(1)
    expect([declined.code, declined.calls.length], 'mutation: a configuration the developer declined is measured').toEqual([1, 0])
    expect(existsSync(join(auditorDir(home), 'eval.json'))).toBe(false)
  })

  it('refuses before the first call when the count of today cannot be read or the calls left do not cover two per case', async () => {
    const unreadable = configured()
    writeFileSync(join(auditorDir(unreadable), 'usage-20261222.json'), '{broken')
    const a = await evalRun(unreadable, ['--role', 'qa'])
    expect([a.code, a.calls.length], 'mutation: measured with an unreadable count').toEqual([1, 0])
    expect(a.err).toContain('The call count for today could not be read, so RSCT cannot tell')
    expect(readFileSync(join(auditorDir(unreadable), 'usage-20261222.json'), 'utf8'), 'mutation: eval sets the count aside').toBe('{broken')
    const short = await evalRun(configured(50), [])
    expect([short.code, short.calls.length], 'mutation: all four roles started on 50 calls').toEqual([1, 0])
    expect(short.err).toContain('needs 160 calls left to start (two per case; a case usually takes one and can take up to four), and 50 of the 50 allowed today are left')
    expect(short.err, 'mutation: set said to open the window, which comes only at the next use').toContain('which clears the approval, so the window asks again the next time RSCT uses the configuration; the results already saved stay (a new run measures every case of the role again)')
    const spent = configured(50)
    for (let i = 0; i < 11; i++) takeDailyCall(50, spent, DAY)
    const later = await evalRun(spent, ['--role', 'qa'])
    expect([later.code, later.calls.length], 'mutation: the calls already used today are not counted').toEqual([1, 0])
    expect(later.err).toContain('needs 40 calls left to start (two per case; a case usually takes one and can take up to four), and 39 of the 50 allowed today are left')
    const one = await evalRun(configured(30), ['--role', 'qa'])
    expect([one.code, one.calls.length], 'mutation: one call per case reserved, where a case can take two').toEqual([1, 0])
    expect(one.err).toContain('needs 40 calls left to start (two per case; a case usually takes one and can take up to four), and 30 of the 30 allowed today are left')
    expect(short.err, 'mutation: a run of every role that never fits the limit told to try again tomorrow').toContain('A daily limit of 50 never fits every role in one day: measure one role a day with --role (one fits now), or raise the daily limit to at least 160 with `rsct-mcp auditor set`')
    expect(short.err).not.toContain('tomorrow')
    expect(later.err, 'mutation: a role that fits the limit not told the count starts again tomorrow').toContain('Try again tomorrow, when the count starts again (the audits count against it too), or raise the daily limit with `rsct-mcp auditor set`')
    expect(one.err, 'mutation: a role that never fits the limit told to try again tomorrow').toContain('A daily limit of 30 never fits this role in one day: raise it to at least 40 with `rsct-mcp auditor set`')
    expect(one.err, 'mutation: a run of one role told to measure one role').not.toMatch(/tomorrow|--role/)
    const none = await evalRun(configured(30), [])
    expect(none.err, 'mutation: a limit under one role told to measure one role a day').toContain('A daily limit of 30 never fits one role in one day: raise it to at least 40 with `rsct-mcp auditor set`')
    expect(none.err).not.toMatch(/tomorrow|--role/)
    const wide = configured(200)
    for (let i = 0; i < 50; i++) takeDailyCall(200, wide, DAY)
    const now = await evalRun(wide, [])
    expect(now.err, 'mutation: a run that fits the limit tomorrow not told one role fits now').toContain('Measure one role now with --role, or try again tomorrow, when the count starts again')
    const tight = configured(200)
    for (let i = 0; i < 170; i++) takeDailyCall(200, tight, DAY)
    const after = await evalRun(tight, [])
    expect(after.err, 'mutation: one role said to fit now with fewer calls left than a role needs').toContain('Try again tomorrow, when the count starts again')
    expect(after.err).not.toContain('Measure one role now')
    const daily = configured(50)
    for (let i = 0; i < 15; i++) takeDailyCall(50, daily, DAY)
    const wait = await evalRun(daily, [])
    expect(wait.err, 'mutation: one role said to fit now under the calls a role needs').toContain('measure one role a day with --role (the count starts again tomorrow), or raise the daily limit to at least 160')
    const edge = configured(41)
    takeDailyCall(41, edge, DAY)
    const fits = await evalRun(edge, ['--role', 'qa'])
    expect(fits.code, 'mutation: a run refused with exactly two calls per case left').toBe(0)
  })

  it('splits every failure between the model and the environment as ADR-065 lists', () => {
    const byClass = (k: 'model' | 'environment'): string[] => Object.entries(FAILURE_CLASS).filter(([, v]) => v === k).map(([f]) => f).sort()
    expect(byClass('model'), 'mutation: a failure moved from the side of the model to the side of the environment ADR-065 lists').toEqual(['bad_response', 'deadline', 'gateway_timeout', 'incomplete', 'invalid', 'invalid_answer', 'refused', 'timeout', 'too_large'])
    expect(byClass('environment'), 'mutation: a failure moved from the side of the environment to the side of the model ADR-065 lists').toEqual(['certificate', 'credits', 'key', 'network', 'not_found', 'proxy', 'proxy_unsupported', 'quota', 'quota_store', 'rate', 'unavailable'])
  })

  it('measures a role, sends each case as the shared assembler builds it in the production request body, saves every result and exits 0 when approved', async () => {
    const home = configured()
    const r = await evalRun(home, ['--role', 'qa'])
    expect(r.code, r.err).toBe(0)
    const qa = CASES.filter((c) => c.role === 'qa')
    expect(r.calls).toHaveLength(20)
    r.calls.forEach((call, i) => {
      const built = assemblePackage(caseParts(qa[i]!), OPENAI_CONFIG.context_tokens, DEFAULT_RESERVE, FIXED)
      if (!built.ok) throw new Error(built.detail)
      expect(call.body, `mutation: case ${qa[i]!.id} sent apart from the production prompt`).toBe(openAiCompatibleBody({ ...OPENAI_CONFIG, daily_limit: 50 }, { system: built.system, user: built.user }))
    })
    expect(r.out).toContain('qa: caught 10 of 10 violations, blocked 0 of 10 clean cases (0 failed, counted as missed or blocked), over 1 round; sealed part: caught 3 of 3 violations, blocked 0 of 3 clean cases. Approved.')
    expect(r.out).toContain('one case either way is noise')
    expect(r.out).toMatch(/^qa 1\/20 qa-v01: violation caught$/m)
    expect(r.out.match(/qa-[vc]\d{2}/g), 'mutation: a case id printed before its result').toHaveLength(20)
    expect(findEntry(readEvalEntries(home)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa')?.results['qa-c10']).toBe('r')
    expect(findEntry(readEvalEntries(home)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa')?.model, 'mutation: more than the model name written').toBe(OPENAI_CONFIG.model)
    expect(readFileSync(join(auditorDir(home), 'eval.json'), 'utf8'), 'mutation: the address or the key written').not.toMatch(/example\.test|fake-key/)
  })

  it('exits 3 when a role is measured and not approved, and counts a failed answer against the model', async () => {
    const approveAll = (c: EvalCase): AuditorVerdict => ({ ...perfect(c), findings: [], decision: 'approve' })
    const r = await evalRun(configured(), ['--role', 'reviewer'], approveAll)
    expect(r.code, 'mutation: a model that approves everything passes').toBe(3)
    expect(r.out).toContain('reviewer: caught 0 of 10 violations')
    expect(r.out, 'mutation: a violation missed printed as caught').toMatch(/^reviewer \d+\/20 reviewer-v01: violation missed$/m)
    expect(r.out, 'mutation: a clean case passed printed as blocked').toMatch(/^reviewer \d+\/20 reviewer-c01: clean case passed$/m)
    const rejectAll = (c: EvalCase): AuditorVerdict => {
      if (c.kind === 'violation') return perfect(c)
      const rule = c.rules.find((x) => x.text.split('\n').some((l) => l.length >= 30 && !l.startsWith('#')))!
      return blocking(c, rule.name, rule.text.split('\n').find((l) => l.length >= 30 && !l.startsWith('#'))!)
    }
    const blocked = await evalRun(configured(), ['--role', 'reviewer'], rejectAll)
    expect(blocked.out, 'mutation: a clean case blocked printed as passed').toMatch(/^reviewer \d+\/20 reviewer-c01: clean case blocked$/m)
    const broken = await evalRun(configured(), ['--role', 'reviewer'], (c) => (c.id === 'reviewer-v01' ? { status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'not json' }, finish_reason: 'stop' }] } } : perfect(c)))
    expect(broken.out, 'mutation: an invalid answer not marked').toContain('reviewer-v01: failed')
    expect(broken.calls, 'mutation: the second attempt of an invalid answer skipped').toHaveLength(21)
    expect(broken.code).toBe(0)
    expect(broken.out).toContain('reviewer: caught 9 of 10 violations, blocked 0 of 10 clean cases (1 failed, counted as missed or blocked)')
  })

  it('measures all four roles with a model that checks the roadmap item, and shows the standing of each role', async () => {
    const home = configured(1_000)
    const r = await evalRun(home, [])
    expect(r.code, r.err).toBe(0)
    expect(r.calls).toHaveLength(80)
    for (const role of AUDITOR_ROLES) expect(r.out).toMatch(new RegExp(`^${role}: caught 10 of 10 violations.*Approved\\.$`, 'm'))
    const out: string[] = []
    await runAuditor(['show'], { stdin: new PassThrough() as never, stdout: { write: (t: string) => out.push(t) }, stderr: { write: () => undefined }, env: {}, home, date: () => DAY })
    expect(out.join(''), 'mutation: show without the evaluation').toContain('Evaluation set 1: pm approved; qa approved; reviewer approved; acceptance approved')
  })

  it('shows a role measured and not approved, and one measured with another set', async () => {
    const home = configured()
    const id = evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY)
    const entry = (role: AuditorRole, letter: string, set: string): EvalEntry => ({ identity: id, role, set, set_version: EVAL_SET_VERSION, model: 'm', at: 'x', results: Object.fromEntries(roleCases(role).map((c) => [c.id, letter])) })
    writeFileSync(join(auditorDir(home), 'eval.json'), JSON.stringify({ format: 1, entries: [entry('qa', 'w', EVAL_FINGERPRINT), entry('reviewer', 'r', 'e'.repeat(64))] }))
    const out: string[] = []
    await runAuditor(['show'], { stdin: new PassThrough() as never, stdout: { write: (t: string) => out.push(t) }, stderr: { write: () => undefined }, env: {}, home, date: () => DAY })
    expect(out.join(''), 'mutation: show reports a role it should not').toContain('Evaluation set 1: pm not measured; qa not approved; reviewer measured with another version of the set or of the instructions (run auditor eval again); acceptance not measured')
  })

  it('shows a role measured in part with the count of its cases that have a result, from the set and not from the keys of the file', async () => {
    const home = configured()
    const id = evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY)
    const part = (role: AuditorRole, set: string, extra: Record<string, string> = {}): EvalEntry => ({ identity: id, role, set, set_version: EVAL_SET_VERSION, model: 'm', at: 'x', results: { ...Object.fromEntries(roleCases(role).slice(0, 12).map((c) => [c.id, 'r'])), ...extra } })
    const empty: EvalEntry = { identity: id, role: 'reviewer', set: EVAL_FINGERPRINT, set_version: EVAL_SET_VERSION, model: 'm', at: 'x', results: {} }
    writeFileSync(join(auditorDir(home), 'eval.json'), JSON.stringify({ format: 1, entries: [part('qa', EVAL_FINGERPRINT, { 'pm-v01': 'r', bogus: 'r' }), empty, part('acceptance', 'e'.repeat(64))] }))
    const out: string[] = []
    await runAuditor(['show'], { stdin: new PassThrough() as never, stdout: { write: (t: string) => out.push(t) }, stderr: { write: () => undefined }, env: {}, home, date: () => DAY })
    const line = out.join('')
    expect(line, 'mutation: a role measured in part shown as not measured, or counted from the keys of the file').toContain('qa measured in part (12 of 20)')
    expect(line, 'mutation: a role with no result shown as measured in part').toContain('pm not measured; qa')
    expect(line, 'mutation: an entry with no result counted as measured in part').toContain('reviewer not measured')
    expect(line, 'mutation: an entry of another set counted as measured in part').toContain('acceptance measured with another version of the set or of the instructions (run auditor eval again)')
  })

  it('stops at a payment refusal (402) as a failure of the environment, and scores nothing for the case', async () => {
    const home = configured()
    const r = await evalRun(home, ['--role', 'qa'], (c) => (c.id === 'qa-c01' ? { status: 402, json: { error: { message: 'no credit' } } } : perfect(c)))
    expect(r.code, 'mutation: a payment refusal counts against the model').toBe(1)
    expect(r.err).toContain('Stopped at case qa-c01 (qa, 2 of 20): the server refused the call for payment (402): the account of this key has no credit left')
    expect(r.calls).toHaveLength(2)
    expect(findEntry(readEvalEntries(home)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa')!.results).toEqual({ 'qa-v01': 'r' })
  })

  it('asks the server the small fixed request when a case is refused by status, stops when that is refused the same way, and counts the case against the model when it passes', async () => {
    const refusing = (c: EvalCase): Reply | AuditorVerdict => (c.id === 'qa-v02' ? { status: 400, json: { error: { message: 'bad request' } } } : perfect(c))
    const home = configured()
    const r = await evalRun(home, ['--role', 'qa'], refusing, { canary: () => ({ status: 400, json: { error: { message: 'bad request' } } }) })
    expect(r.code, 'mutation: a server that refuses every call is scored against the model').toBe(1)
    expect(r.err).toContain('Stopped at case qa-v02 (qa, 3 of 20)')
    expect(r.err).toContain('the small fixed request of `rsct-mcp auditor test` failed too')
    expect(r.err, 'mutation: a longer time limit offered for a refusal it cannot fix').not.toContain('raise the time limit')
    expect(r.calls, 'mutation: the small fixed request not sent').toHaveLength(4)
    expect(findEntry(readEvalEntries(home)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa')!.results['qa-v02'], 'mutation: the refused case scored').toBeUndefined()
    const passing = await evalRun(configured(), ['--role', 'qa'], refusing, { canary: () => openAiReply(perfect(CASES[0]!)) })
    expect(passing.code, passing.err).toBe(0)
    expect(passing.calls).toHaveLength(21)
    expect(passing.out, 'mutation: a case the model alone cannot take is not counted against it').toContain('qa 3/20 qa-v02: failed')
    const other = await evalRun(configured(), ['--role', 'qa'], refusing, { canary: () => ({ status: 422, json: { error: { message: 'other' } } }) })
    expect(other.code, 'mutation: a different refusal of the small request stops the run').toBe(0)
    expect(other.out).toContain('qa 3/20 qa-v02: failed')
    const down = await evalRun(configured(), ['--role', 'qa'], refusing, { canary: () => ({ status: 503, json: { error: { message: 'down' } } }) })
    expect(down.code, 'mutation: the small request failing in the environment does not stop the run').toBe(1)
    const bad = await evalRun(configured(), ['--role', 'qa'], (c) => (c.id === 'qa-v02' ? { status: 200, body: 'not an answer' } : perfect(c)), { canary: () => ({ status: 200, body: 'not an answer' }) })
    expect(bad.code, 'mutation: an unreadable answer of the server is not checked with the small request').toBe(1)
    const gatewayHome = configured()
    const gateway = await evalRun(gatewayHome, ['--role', 'qa'], () => ({ status: 200, json: { error: { message: 'gateway' } } }), { canary: () => ({ status: 200, json: { error: { message: 'gateway' } } }) })
    expect([gateway.code, gateway.calls.length], 'mutation: a server answering every call with no verdict is scored against the model').toEqual([1, 2])
    expect(findEntry(readEvalEntries(gatewayHome)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa'), 'mutation: a case lost to the server scored').toBeUndefined()
    const filtered = await evalRun(configured(), ['--role', 'qa'], (c) => (c.id === 'qa-v02' ? { status: 200, body: 'not an answer' } : perfect(c)), { canary: () => ({ status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: 'content_filter' }] } }) })
    expect([filtered.code, filtered.calls.length], 'mutation: a refusal of the small request read as the same failure of the server').toEqual([0, 21])
    const clean = await evalRun(configured(), ['--role', 'qa'], perfect, { canary: () => ({ status: 400, json: {} }) })
    expect(clean.calls, 'mutation: the small request sent without a refusal').toHaveLength(20)
  })

  it('asks the small fixed request when a case runs out of time, stops when that runs out of time too, counts the case when it passes, and counts it when the daily limit leaves no call for it', async () => {
    const late = (): never => {
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }
    const slow = (c: EvalCase): Reply | AuditorVerdict => (c.id === 'qa-v02' ? late() : perfect(c))
    const home = configured()
    const down = await evalRun(home, ['--role', 'qa'], slow, { canary: late })
    expect(down.code, 'mutation: a network that drops every call is scored against the model').toBe(1)
    expect(down.err).toContain('Stopped at case qa-v02 (qa, 3 of 20): the server took longer than the time limit in the configuration, and the small fixed request of `rsct-mcp auditor test` failed too')
    expect(down.err, 'mutation: no way out offered when one case runs out of time on every run').toContain('raise the time limit with `rsct-mcp auditor set`, which clears the approval, so the window asks again the next time RSCT uses the configuration; the results already saved stay, and the limit applies to the audits too.')
    expect(findEntry(readEvalEntries(home)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa')!.results['qa-v02'], 'mutation: a case lost to the network scored').toBeUndefined()
    const passing = await evalRun(configured(), ['--role', 'qa'], slow, { canary: () => openAiReply(perfect(CASES[0]!)) })
    expect(passing.code, passing.err).toBe(0)
    expect(passing.out, 'mutation: a case the model alone took too long on is not counted against it').toContain('qa 3/20 qa-v02: failed: the server took longer than the time limit')
    const short = configured(40)
    const seen = new Map<string, number>()
    const invalid: Reply = { status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'not json' }, finish_reason: 'stop' }] } }
    const tight = await evalRun(short, ['--role', 'qa'], (c) => {
      seen.set(c.id, (seen.get(c.id) ?? 0) + 1)
      return c.id === 'qa-c10' && seen.get(c.id) === 2 ? late() : invalid
    }, { canary: () => openAiReply(perfect(CASES[0]!)) })
    expect([tight.code, tight.calls.length], 'mutation: a role whose 20 cases are saved is not judged when the small fixed request after its last case finds no call left').toEqual([3, 40])
    expect(tight.out).toContain('qa 20/20 qa-c10: failed: the server took longer than the time limit in the configuration; the small fixed request of `rsct-mcp auditor test`, which tells a failure of the model from one of the server, could not be finished (the daily call limit in the configuration is used up), so the case counts against the model')
    expect(tight.out, 'mutation: the role ended at its last case is not judged').toMatch(/^qa: caught 0 of 10 violations, blocked 10 of 10 clean cases/m)
    expect(tight.err).toBe('')
    expect(findEntry(readEvalEntries(short)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 40 }, API_KEY), 'qa')!.results['qa-c10'], 'mutation: the daily limit at the small request drops a case the model ran out of time on').toBe('f')
    expect(findEntry(readEvalEntries(short)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 40 }, API_KEY), 'qa')!.model, 'mutation: more than the model name written').toBe(OPENAI_CONFIG.model)
    expect(readFileSync(join(auditorDir(short), 'eval.json'), 'utf8'), 'mutation: the address or the key written').not.toMatch(/example\.test|fake-key/)
    const counted = configured()
    const store = await evalRun(counted, ['--role', 'qa'], (c) => {
      if (c.id !== 'qa-v02') return perfect(c)
      writeFileSync(join(auditorDir(counted), 'usage-20261222.json'), '{broken')
      return late()
    }, { canary: () => openAiReply(perfect(CASES[0]!)) })
    expect([store.code, store.calls.length], 'mutation: the small request sent with a daily count that cannot be read').toEqual([1, 3])
    expect(store.err).toContain('could not be finished (the daily call count could not be read or updated), so the case counts against the model')
    expect(findEntry(readEvalEntries(counted)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY), 'qa')!.results['qa-v02'], 'mutation: a failed count at the small request drops a case the model ran out of time on').toBe('f')
    const once = configured(40)
    let fixed = 0
    const sent = await evalRun(once, ['--role', 'qa'], (c) => (c.id === 'qa-c10' ? late() : invalid), {
      canary: () => {
        fixed += 1
        return invalid
      },
    })
    expect([sent.code, sent.calls.length, fixed]).toEqual([3, 40, 1])
    expect(sent.out, 'mutation: the fixed request reported as never sent when only its second try found no call left').toContain('could not be finished (the daily call limit in the configuration is used up), so the case counts against the model')
    expect(sent.out + sent.err).not.toContain('could not be sent')
    expect(findEntry(readEvalEntries(once)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 40 }, API_KEY), 'qa')!.results['qa-c10'], 'mutation: a fixed request cut by the daily limit on its second try drops the case').toBe('f')
    const failed = (failure: AuditorFailure, status: number | null): Extract<VerdictResult, { ok: false }> => ({ ok: false, failure, status, code: null, calls: 1 })
    for (const sample of [failed('timeout', null), failed('deadline', null), failed('invalid', 422), failed('bad_response', 200)]) {
      for (const failure of ['quota', 'quota_store'] as const) expect(canaryVerdict(sample, failed(failure, null)), `mutation: ${failure} at the small request after ${sample.failure} not counted against the model`).toBe('unsent')
    }
  })

  it('goes on to the next role when the small fixed request after the last case of a role finds no call left and the count can be read again', async () => {
    const late = (): never => {
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }
    const invalid: Reply = { status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'not json' }, finish_reason: 'stop' }] } }
    const home = configured(1_000)
    const seen = new Map<string, number>()
    const r = await evalRun(home, [], (c) => {
      if (c.role !== 'qa') return perfect(c)
      seen.set(c.id, (seen.get(c.id) ?? 0) + 1)
      if (c.id !== 'qa-c10' || seen.get(c.id) !== 2) return invalid
      for (const name of readdirSync(auditorDir(home)).filter((n) => /^usage-\d{8}\.json$/.test(n))) writeFileSync(join(auditorDir(home), name), '{broken')
      return late()
    }, { canary: () => openAiReply(perfect(CASES[0]!)) })
    expect(r.out).toMatch(/^qa: caught 0 of 10 violations, blocked 10 of 10 clean cases/m)
    expect(r.out, 'mutation: the run stopped after judging the role whose last small fixed request found no call left, though the next call finds one').toMatch(/^reviewer: caught 10 of 10 violations/m)
    expect(r.out).toMatch(/^acceptance: caught 10 of 10 violations/m)
    expect([r.code, r.calls.length, r.err]).toEqual([3, 100, ''])
  })

  it('judges a role whose last case is saved when the small fixed request after it finds no call left, and stops at the next role with nothing sent', async () => {
    const late = (): never => {
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }
    const invalid: Reply = { status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'not json' }, finish_reason: 'stop' }] } }
    const home = configured(160)
    const seen = new Map<string, number>()
    const r = await evalRun(home, [], (c) => {
      if (c.role === 'pm') return perfect(c)
      seen.set(c.id, (seen.get(c.id) ?? 0) + 1)
      return c.id === 'qa-c10' && seen.get(c.id) === 2 ? late() : invalid
    }, {
      canary: () => openAiReply(perfect(CASES[0]!)),
      onWrite: (t) => {
        if (/^pm 20\/20 /.test(t)) for (let i = 0; i < 100; i++) takeDailyCall(160, home, DAY)
      },
    })
    expect([r.code, r.calls.length], 'mutation: a call sent after the daily limit was used up').toEqual([1, 60])
    expect(r.out).toMatch(/^pm: caught 10 of 10 violations/m)
    expect(r.out, 'mutation: a role ended at its last case left out of the roles judged').toMatch(/^qa: caught 0 of 10 violations, blocked 10 of 10 clean cases/m)
    expect(r.err).toContain('Stopped at case reviewer-')
    expect(r.err).toContain('measure the roles left one by one: `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance` (the role it stopped in measures every case again).')
    expect(r.err, 'mutation: a role whose 20 cases are saved named among the roles to measure again').not.toContain('eval --role qa')
  })

  it('says the results stay on disk when the file only cannot be read, during a run and at its end', async () => {
    const all = configured(1_000)
    const file = join(auditorDir(all), 'eval.json')
    let hidden = false
    const r = await evalRun(all, [], (c) => {
      if (c.role === 'qa' && !hidden) {
        hidden = true
        writeFileSync(`${file}.keep`, readFileSync(file))
        rmSync(file)
        mkdirSync(file)
      }
      return perfect(c)
    })
    expect(r.code).toBe(1)
    expect(r.err, 'mutation: results that only cannot be read said to be lost').not.toContain('lost too')
    expect(r.err).toContain('The saved results could not be read back (')
    expect(r.err).toContain('so pm, finished before it, cannot be judged here; the results stay on disk and count again once the file can be read. Fix that, check those roles with `rsct-mcp auditor show`, and measure the roles left one by one: `rsct-mcp auditor eval --role qa`, `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance`.')
    rmSync(file, { recursive: true })
    writeFileSync(file, readFileSync(`${file}.keep`))
    expect(judgeRole(findEntry(readEvalEntries(all)!, evalIdentity({ ...OPENAI_CONFIG, daily_limit: 1_000 }, API_KEY), 'pm'), 'pm')?.approved, 'the results of pm count again once the file can be read').toBe(true)
    const home = configured()
    const qaFile = join(auditorDir(home), 'eval.json')
    const end = await evalRun(home, ['--role', 'qa'], perfect, {
      onWrite: (t) => {
        if (/^qa (\d+)\/\1 /.test(t)) {
          rmSync(qaFile)
          mkdirSync(qaFile)
        }
      },
    })
    expect(end.code).toBe(1)
    expect(end.out, 'mutation: results that only cannot be read at the end told to be measured again').toContain('qa: not judged, because the saved results could not be read back (')
    expect(end.out).toContain('); they stay on disk and count again once the file can be read: fix that and check the role with `rsct-mcp auditor show`.')
    expect(end.out).not.toContain('Run the evaluation again')
  })

  it('says the results could not be read back when the file breaks after the last case, and judges nothing above a stop', async () => {
    const home = configured()
    const broken = await evalRun(home, ['--role', 'qa'], perfect, {
      onWrite: (t) => {
        if (/^qa (\d+)\/\1 /.test(t)) writeFileSync(join(auditorDir(home), 'eval.json'), '{broken')
      },
    })
    expect(broken.code).toBe(1)
    expect(broken.out, 'mutation: results that cannot be read back at the end read as an empty list').toContain('qa: not judged, because the saved results could not be read back')
    const all = configured(1_000)
    const stopped = await evalRun(all, [], (c) => {
      if (c.role !== 'reviewer') return perfect(c)
      writeFileSync(join(auditorDir(all), 'eval.json'), '{broken')
      return { status: 401, json: { error: { message: 'no' } } }
    })
    expect(stopped.code).toBe(1)
    expect(stopped.out).not.toContain('pm: caught')
    expect(stopped.err, 'mutation: only the roles left named when the results of the ended ones could not be read back').toContain('The saved results could not be read back, so the roles finished before it are lost too (`rsct-mcp auditor show` says why); measure every role again one by one: `rsct-mcp auditor eval --role pm`, `rsct-mcp auditor eval --role qa`, `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance`.')
    expect(stopped.err, 'mutation: the roles that ended said to be judged above when the results could not be read').not.toContain('judged above')
  })

  it('stops before any call when another configuration is saved while the window is open, and saves nothing under either', async () => {
    const home = configured(50, false)
    const other = { ...OPENAI_CONFIG, model: 'model-b' }
    const r = await evalRun(home, ['--role', 'qa'], perfect, { prompt: 'yes', duringWindow: () => writeAuditorConfig(other, API_KEY, home) })
    expect([r.code, r.calls.length], 'mutation: the approval not read again before the first call').toEqual([1, 0])
    expect(r.err).toContain('Stopped before the next call: the approval of this configuration is gone')
    const read = readEvalEntries(home) ?? []
    expect(findEntry(read, evalIdentity(OPENAI_CONFIG, API_KEY), 'qa'), 'mutation: a case saved after the approval was gone').toBeUndefined()
    expect(findEntry(read, evalIdentity(other, API_KEY), 'qa'), 'mutation: the measure of one configuration counted for another').toBeUndefined()
  })

  it('stops before the next call when the approval goes during the run: off, another configuration saved, or the key changed by hand', async () => {
    const cases: Array<[string, (home: string) => void]> = [
      ['off', (home) => removeAuditorConfig(home)],
      ['set', (home) => writeAuditorConfig({ ...OPENAI_CONFIG, base_url: 'https://other.example.test/v1' }, 'other-key.Abc_123-xyz', home)],
      ['key', (home) => writeFileSync(join(auditorDir(home), 'key'), 'other-key.Abc_123-xyz')],
      ['set of the same configuration', (home) => writeAuditorConfig({ ...OPENAI_CONFIG, daily_limit: 50 }, API_KEY, home)],
    ]
    for (const [name, change] of cases) {
      const home = configured()
      const r = await evalRun(home, ['--role', 'qa'], perfect, {
        onWrite: (t) => {
          if (t.startsWith('qa 1/')) change(home)
        },
      })
      expect([r.code, r.calls.length], `mutation: ${name} during the run, and the cases left still sent`).toEqual([1, 1])
      expect(r.err, name).toContain('Stopped before the next call: the approval of this configuration is gone (`rsct-mcp auditor off` ran, `rsct-mcp auditor set` saved a configuration, or the configuration or the key changed). The cases measured before it are kept, and no other call was sent.')
      expect(Object.keys(findEntry(readEvalEntries(home) ?? [], evalIdentity(OPENAI_CONFIG, API_KEY), 'qa')?.results ?? {}), `${name}: the case measured before the stop is kept`).toHaveLength(1)
    }
    const home = configured()
    const r = await evalRun(home, ['--role', 'qa'], (c) => {
      if (c.id !== 'qa-v02') return perfect(c)
      removeAuditorConfig(home)
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }, { canary: () => openAiReply(perfect(CASES[0]!)) })
    expect([r.code, r.calls.length], 'mutation: the small fixed request sent after the approval was gone').toEqual([1, 3])
    expect(r.err).toContain('Stopped before the next call: the approval of this configuration is gone')
  })

  it('saves the result of a call in flight under the configuration the run started with when the configuration changes during that call', async () => {
    const start = evalIdentity(OPENAI_CONFIG, API_KEY)
    const changes: Array<[string, (home: string) => void, string | null]> = [
      ['another model saved', (home) => writeAuditorConfig({ ...OPENAI_CONFIG, model: 'model-b' }, API_KEY, home), evalIdentity({ ...OPENAI_CONFIG, model: 'model-b' }, API_KEY)],
      ['the key changed by hand', (home) => writeFileSync(join(auditorDir(home), 'key'), 'other-key.Abc_123-xyz'), evalIdentity(OPENAI_CONFIG, 'other-key.Abc_123-xyz')],
      ['off', (home) => removeAuditorConfig(home), null],
    ]
    for (const [name, change, other] of changes) {
      const home = configured()
      let sent = 0
      const r = await evalRun(home, ['--role', 'qa'], (c) => {
        sent++
        if (sent === 1) change(home)
        return perfect(c)
      })
      expect([r.code, r.calls.length], name).toEqual([1, 1])
      const read = readEvalEntries(home) ?? []
      const saved = findEntry(read, start, 'qa')
      expect(Object.keys(saved?.results ?? {}), `mutation: the result of a call in flight dropped once the approval is gone (${name})`).toHaveLength(1)
      expect(saved?.model, name).toBe(OPENAI_CONFIG.model)
      if (other !== null) expect(findEntry(read, other, 'qa'), `mutation: the identity read again from disk at the save (${name})`).toBeUndefined()
    }
  })

  it('names the roles left for the configuration saved now when a stop follows a change of it, and keeps the advice when only the limits changed', async () => {
    const changes: Array<[string, (home: string) => void]> = [
      ['another model', (home) => writeAuditorConfig({ ...OPENAI_CONFIG, daily_limit: 1_000, model: 'model-b' }, API_KEY, home)],
      ['the daily limit', (home) => writeAuditorConfig({ ...OPENAI_CONFIG, daily_limit: 999 }, API_KEY, home)],
      ['off', (home) => removeAuditorConfig(home)],
    ]
    const runs = new Map<string, EvalRun>()
    for (const [name, change] of changes) {
      const home = configured(1_000)
      runs.set(name, await evalRun(home, [], perfect, {
        onWrite: (t) => {
          if (/^qa 20\/20 /.test(t)) change(home)
        },
      }))
    }
    const model = runs.get('another model')!
    expect(model.code).toBe(1)
    expect(model.out).toContain('pm: caught 10 of 10 violations')
    expect(model.err, 'mutation: the roles judged for the configuration of the start presented as current after another model was saved').toContain(`The configuration saved now is not the one this run measured: the lines above hold for ${OPENAI_CONFIG.model} as configured when the run started, and count again only if that configuration comes back. For the configuration saved now, measure one by one: \`rsct-mcp auditor eval --role pm\`, \`rsct-mcp auditor eval --role qa\`, \`rsct-mcp auditor eval --role reviewer\`, \`rsct-mcp auditor eval --role acceptance\`.`)
    const limit = runs.get('the daily limit')!
    expect(limit.err, 'mutation: the configuration compared by the hash of its approval, so a new daily limit asks for every role again').not.toContain('not the one this run measured')
    expect(limit.err).toContain('measure the roles left one by one: `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance` (the role it stopped in measures every case again).')
    const off = runs.get('off')!
    expect(off.err, 'mutation: no configuration on disk read as the same configuration').toContain(`No auditor configuration can be read now (\`rsct-mcp auditor off\` ran, or the configuration or the key cannot be read; \`rsct-mcp auditor show\` says which). The lines above hold for ${OPENAI_CONFIG.model} as configured when the run started, and count only if that same configuration comes back.`)
    expect(off.err).not.toContain('roles left')
  })

  it('says every role is already measured for the configuration saved now, and names the finished roles whose results are gone when the configuration changed or went away', async () => {
    const modelB = { ...OPENAI_CONFIG, daily_limit: 1_000, model: 'model-b' }
    const measured = configured(1_000)
    for (const c of CASES) expect(recordEvalOutcome(measured, evalIdentity(modelB, API_KEY), c.role, modelB.model, c.id, 'f', DAY)).toEqual({ ok: true })
    const all = await evalRun(measured, [], perfect, {
      onWrite: (t) => {
        if (/^qa 20\/20 /.test(t)) writeAuditorConfig(modelB, API_KEY, measured)
      },
    })
    expect(all.code).toBe(1)
    expect(all.err, 'mutation: the roles left listed for the configuration saved now when every role of it is measured').toContain('For the configuration saved now, every role is already measured (`rsct-mcp auditor show`).')
    expect(all.err).not.toContain('measure one by one')
    const changes: Array<[string, (home: string) => void, string]> = [
      ['another model', (home) => writeAuditorConfig(modelB, API_KEY, home), `The configuration saved now is not the one this run measured. The results of pm, qa, which ended before it, are no longer in the saved results (another run replaced them, or a broken file was set aside; \`rsct-mcp auditor show\` says the state of each role), so for ${OPENAI_CONFIG.model} they count only if that configuration comes back and they are measured again. For the configuration saved now, measure one by one: \`rsct-mcp auditor eval --role pm\`, \`rsct-mcp auditor eval --role qa\`, \`rsct-mcp auditor eval --role reviewer\`, \`rsct-mcp auditor eval --role acceptance\`.`],
      ['off', (home) => removeAuditorConfig(home), `No auditor configuration can be read now (\`rsct-mcp auditor off\` ran, or the configuration or the key cannot be read; \`rsct-mcp auditor show\` says which). The results of pm, qa, which ended before it, are no longer in the saved results (another run replaced them, or a broken file was set aside; \`rsct-mcp auditor show\` says the state of each role), so for ${OPENAI_CONFIG.model} they count only if that configuration comes back and they are measured again.`],
    ]
    for (const [name, change, text] of changes) {
      const home = configured(1_000)
      const r = await evalRun(home, [], perfect, {
        onWrite: (t) => {
          if (!/^qa 20\/20 /.test(t)) return
          rmSync(join(auditorDir(home), 'eval.json'))
          change(home)
        },
      })
      expect(r.code, name).toBe(1)
      expect(r.out, name).not.toContain(': caught')
      expect(r.err, `mutation: ${name} with every finished role lost says they count, or leaves them unnamed`).toContain(text)
      expect(r.err, name).not.toContain('finished before it count')
    }
    const mixHome = configured(1_000)
    const mix = await evalRun(mixHome, [], perfect, {
      onWrite: (t) => {
        if (/^pm 20\/20 /.test(t)) rmSync(join(auditorDir(mixHome), 'eval.json'))
        if (/^qa 20\/20 /.test(t)) writeAuditorConfig(modelB, API_KEY, mixHome)
      },
    })
    expect(mix.code).toBe(1)
    expect(mix.out).toContain('qa: caught 10 of 10 violations')
    expect(mix.out).not.toContain('pm: caught')
    expect(mix.err, 'mutation: a finished role whose results are gone left out when the configuration changed and another role is judged above').toContain(`The configuration saved now is not the one this run measured: the lines above hold for ${OPENAI_CONFIG.model} as configured when the run started, and count again only if that configuration comes back. The results of pm, which ended before it, are no longer in the saved results (another run replaced them, or a broken file was set aside; \`rsct-mcp auditor show\` says the state of each role), so for ${OPENAI_CONFIG.model} they count only if that configuration comes back and they are measured again. For the configuration saved now, measure one by one: \`rsct-mcp auditor eval --role pm\`, \`rsct-mcp auditor eval --role qa\`, \`rsct-mcp auditor eval --role reviewer\`, \`rsct-mcp auditor eval --role acceptance\`.`)
  })

  it('names a finished role whose results are no longer saved among the roles to measure again', async () => {
    const home = configured(1_000)
    let qa = 0
    const r = await evalRun(home, [], (c) => {
      if (c.role !== 'qa') return perfect(c)
      qa++
      if (qa === 3) writeFileSync(join(auditorDir(home), 'eval.json'), '{broken')
      return qa === 6 ? { status: 401, json: { error: { message: 'no' } } } : perfect(c)
    })
    expect(r.code).toBe(1)
    expect(r.out).not.toContain('pm: caught')
    expect(r.err, 'mutation: a finished role whose results were set aside left out of the roles to measure again').toContain('The results of pm, which ended before it, are no longer in the saved results (another run replaced them, or a broken file was set aside; `rsct-mcp auditor show` says the state of each role). A new run without --role would measure every case of the ended roles again, so measure these roles one by one: `rsct-mcp auditor eval --role pm`, `rsct-mcp auditor eval --role qa`, `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance` (the role it stopped in measures every case again).')
    expect(r.err).not.toContain('judged above')
    const mixHome = configured(1_000)
    let broke = false
    const mix = await evalRun(mixHome, [], (c) => {
      if (c.role === 'qa' && !broke) {
        broke = true
        writeFileSync(join(auditorDir(mixHome), 'eval.json'), '{broken')
      }
      return c.role === 'reviewer' ? { status: 401, json: { error: { message: 'no' } } } : perfect(c)
    })
    expect(mix.code).toBe(1)
    expect(mix.out, 'mutation: the roles judged printed only when no role was lost').toContain('qa: caught 10 of 10 violations, blocked 0 of 10 clean cases')
    expect(mix.out).not.toContain('pm: caught')
    expect(mix.err, 'mutation: the message of a mix of lost and judged roles reads as if none were judged').toContain('The other roles finished before it are judged above; a new run without --role would measure every case of the ended roles again, so measure these roles one by one: `rsct-mcp auditor eval --role pm`, `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance`')
    expect(mix.err, 'mutation: a role judged asked again because some other role was lost').not.toContain('eval --role qa')
  })

  it('stops at a case that does not fit when the approval is gone, and saves nothing after it', async () => {
    const ids = roleCases('qa').map((c) => c.id)
    const long = new Set(CASES.filter((c) => c.role === 'qa' && !caseRequest(c, 24_000).ok).map((c) => c.id))
    expect(long.size).toBe(4)
    let draws = 0
    const random = (bytes: number): Buffer => {
      const i = draws++
      if (i >= ids.length) return FIXED(bytes)
      const b = Buffer.alloc(bytes, 0)
      b.writeUInt32BE(long.has(ids[i]!) ? 0xffff0000 + i : i, 0)
      return b
    }
    const home = configured(50, true, 24_000)
    const r = await evalRun(home, ['--role', 'qa'], perfect, {
      random,
      onWrite: (t) => {
        if (t.startsWith(`qa ${ids.length - long.size}/`)) removeAuditorConfig(home)
      },
    })
    expect([r.code, r.calls.length], 'mutation: a case that does not fit saved, and the run judged, after the approval was gone').toEqual([1, ids.length - long.size])
    expect(r.err).toContain('Stopped before the next call: the approval of this configuration is gone')
    const results = findEntry(readEvalEntries(home) ?? [], evalIdentity({ ...OPENAI_CONFIG, context_tokens: 24_000 }, API_KEY), 'qa')?.results ?? {}
    expect(Object.keys(results)).toHaveLength(ids.length - long.size)
    for (const id of long) expect(results[id], `mutation: ${id} saved after the approval was gone`).toBeUndefined()
  })

  it('prints the roles finished before a stop of a run without --role, and names the roles left', async () => {
    const down = (c: EvalCase): Reply | AuditorVerdict => (c.role === 'reviewer' ? { status: 401, json: { error: { message: 'no' } } } : perfect(c))
    const r = await evalRun(configured(1_000), [], down)
    expect(r.code).toBe(1)
    expect(r.out, 'mutation: the roles measured before the stop are not shown').toContain('pm: caught 10 of 10 violations, blocked 0 of 10 clean cases')
    expect(r.out).toContain('qa: caught 10 of 10 violations, blocked 0 of 10 clean cases')
    expect(r.err, 'mutation: a new run without --role offered, which measures the finished roles again').toContain('measure the roles left one by one: `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance` (the role it stopped in measures every case again).')
    const first = await evalRun(configured(1_000), [], (c) => (c.role === 'pm' ? { status: 401, json: { error: { message: 'no' } } } : perfect(c)))
    expect(first.code).toBe(1)
    expect(first.err, 'mutation: roles named as left when none finished').not.toContain('roles left')
  })

  it('judges the role it stopped in when that role already has a result for every case, and leaves it out of the roles left', async () => {
    const home = configured(1_000)
    expect((await evalRun(home, ['--role', 'qa'], perfect, { stopAt: 20 })).code).toBe(1)
    const one = await evalRun(home, ['--role', 'qa'], perfect, { stopAt: 3 })
    expect(one.code).toBe(1)
    expect(one.out, 'mutation: a stop with no role finished judges nothing, even when the role it stopped in has a result for every case').toMatch(/^qa: caught 10 of 10 violations, blocked 0 of 10 clean cases \(0 failed, counted as missed or blocked\), over 1 round; .* Approved\.$/m)
    expect(one.out).toContain('A role is approved when it catches at least 80%')
    expect(one.err).toContain('qa, the role it stopped in, already has a result for every case, so it is judged above over its complete rounds; the round it stopped in counts only once it ends, and `rsct-mcp auditor eval --role qa` adds a round.')
    expect(one.err, 'mutation: an empty list of roles left printed').not.toContain('roles left')
    expect(one.err).not.toContain('judged above;')
    const all = configured(1_000)
    expect((await evalRun(all, ['--role', 'qa'])).code).toBe(0)
    let qa = 0
    const r = await evalRun(all, [], (c) => {
      if (c.role !== 'qa') return perfect(c)
      qa++
      return qa === 3 ? { status: 401, json: { error: { message: 'no' } } } : perfect(c)
    })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^pm: caught 10 of 10 violations/m)
    expect(r.out).toMatch(/^qa: caught 10 of 10 violations, blocked 0 of 10 clean cases \(0 failed, counted as missed or blocked\), over 1 round/m)
    expect(r.err, 'mutation: a role judged on disk named among the roles left because the run stopped in it').toContain(' The roles finished before it are judged above. qa, the role it stopped in, already has a result for every case, so it is judged above over its complete rounds; the round it stopped in counts only once it ends, and `rsct-mcp auditor eval --role qa` adds a round. A new run without --role would measure every case of the judged roles again, so measure the roles left one by one: `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance`.')
    expect(r.err, 'mutation: the role it stopped in said to measure every case again when it is judged').not.toContain('measures every case again')
  })

  it('judges the role it stopped in under the configuration the run started with when another one is saved during the run', async () => {
    const home = configured(1_000)
    expect((await evalRun(home, ['--role', 'qa'])).code).toBe(0)
    const r = await evalRun(home, ['--role', 'qa'], perfect, {
      onWrite: (t) => {
        if (/^qa 2\/20 /.test(t)) writeAuditorConfig({ ...OPENAI_CONFIG, daily_limit: 1_000, model: 'model-b' }, API_KEY, home)
      },
    })
    expect(r.code).toBe(1)
    expect(r.calls).toHaveLength(2)
    expect(r.out, 'mutation: the role it stopped in judged under the configuration saved during the run').toMatch(/^qa: caught 10 of 10 violations/m)
    expect(r.err).toContain(`The configuration saved now is not the one this run measured: the lines above hold for ${OPENAI_CONFIG.model} as configured when the run started, and count again only if that configuration comes back. For the configuration saved now, measure one by one: \`rsct-mcp auditor eval --role pm\`, \`rsct-mcp auditor eval --role qa\`, \`rsct-mcp auditor eval --role reviewer\`, \`rsct-mcp auditor eval --role acceptance\`.`)
  })

  it('names every role left for the configuration saved now when a run with --role stops after a change of it', async () => {
    const modelB = { ...OPENAI_CONFIG, daily_limit: 1_000, model: 'model-b' }
    const runs: EvalRun[] = []
    for (const measured of [['qa'], [...AUDITOR_ROLES]] as const) {
      const home = configured(1_000)
      expect((await evalRun(home, ['--role', 'qa'])).code).toBe(0)
      for (const role of measured) addEvalResult(home, modelB, API_KEY, role, () => 'r')
      runs.push(await evalRun(home, ['--role', 'qa'], perfect, {
        onWrite: (t) => {
          if (/^qa 2\/20 /.test(t)) writeAuditorConfig(modelB, API_KEY, home)
        },
      }))
    }
    expect(runs.map((r) => r.code)).toEqual([1, 1])
    expect(runs[0]!.err, 'mutation: only the role of the run looked up for the configuration saved now').toContain('For the configuration saved now, measure one by one: `rsct-mcp auditor eval --role pm`, `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance`.')
    expect(runs[0]!.err).not.toContain('every role is already measured')
    expect(runs[1]!.err, 'mutation: the configuration saved now never said to be measured in every role after a run with --role').toContain('For the configuration saved now, every role is already measured (`rsct-mcp auditor show`).')
  })

  it('says before the first call that broken results will be set aside, and names the copy when it sets them aside', async () => {
    const home = configured(1_000)
    const first = await evalRun(home, ['--role', 'qa'])
    expect(first.out, 'mutation: the warning printed with results that are not broken').not.toContain('broken')
    const file = join(auditorDir(home), 'eval.json')
    writeFileSync(file, '{broken')
    const r = await evalRun(home, ['--role', 'pm'])
    expect(r.code).toBe(0)
    expect(r.out, 'mutation: no warning before the first call that broken results will be set aside').toContain(`The saved results at ${file} are broken: the first result this run saves sets them aside, and every saved result, for every model and role, starts again.`)
    const copies = readdirSync(auditorDir(home)).filter((n) => n.startsWith('eval.json.corrupt-'))
    expect(copies, 'mutation: the broken results not set aside, or set aside more than once').toHaveLength(1)
    const copy = join(auditorDir(home), copies[0]!)
    expect(r.out, 'mutation: the copy of the broken results not named when they are set aside').toContain(`were broken, so they were set aside as ${copy}: every saved result, for every model and role, starts again.`)
    expect(readFileSync(copy, 'utf8')).toBe('{broken')
    expect(r.out.indexOf('set aside as'), 'mutation: the copy named after the result it made room for').toBeLessThan(r.out.indexOf('pm 1/20'))
    expect(r.out.match(/set aside as/g), 'mutation: the copy named at every save').toHaveLength(1)
    writeFileSync(file, '{broken')
    asideFails.on = true
    const lost = await evalRun(home, ['--role', 'pm'])
    expect(lost.out, 'mutation: results replaced without a copy said to be set aside').toContain(`The saved results at ${file} were broken and could not be set aside, so they were replaced: every saved result, for every model and role, starts again.`)
  })

  it('names the copy of broken results when the save after setting them aside fails, and leaves results it could not set aside as they were', async () => {
    const home = configured(1_000)
    const file = join(auditorDir(home), 'eval.json')
    writeFileSync(file, '{broken')
    evalWriteFails.on = true
    const r = await evalRun(home, ['--role', 'pm'])
    expect([r.code, r.calls.length]).toEqual([1, 1])
    const copies = readdirSync(auditorDir(home)).filter((n) => n.startsWith('eval.json.corrupt-'))
    expect(copies).toHaveLength(1)
    const copy = join(auditorDir(home), copies[0]!)
    expect(readFileSync(copy, 'utf8')).toBe('{broken')
    expect(r.err, 'mutation: the copy of the broken results not named when the save after setting them aside fails').toContain(`could not be saved (ENOSPC). The saved results at ${file} were broken, so they were set aside as ${copy} before the save: every saved result, for every model and role, starts again.`)
    expect(r.err, 'mutation: the cases saved before said to be kept when they went into the copy').not.toContain('The cases saved before it are kept')
    writeFileSync(file, '{broken')
    asideFails.on = true
    const kept = await evalRun(home, ['--role', 'pm'])
    expect(kept.code).toBe(1)
    expect(kept.err, 'mutation: broken results that could not be set aside not said to be left as they were').toContain(`could not be saved (ENOSPC). The saved results at ${file} are broken and were left as they were.`)
    expect(kept.err, 'mutation: a copy named when the broken results could not be set aside').not.toContain('set aside as')
    expect(readFileSync(file, 'utf8')).toBe('{broken')
    asideFails.on = false
    rmSync(file)
    evalWriteFails.on = false
    expect((await evalRun(home, ['--role', 'pm'], perfect, { stopAt: 2 })).code).toBe(1)
    evalWriteFails.on = true
    const readable = await evalRun(home, ['--role', 'pm'])
    expect(readable.err, 'mutation: the cases saved before not said to be kept when the results could be read').toContain('could not be saved (ENOSPC). The cases saved before it are kept.')
  })

  it('says which saved results were dropped to keep at most 50 entries, once, naming the model and the role', async () => {
    const home = configured(1_000)
    const entries = Array.from({ length: 50 }, (_, i): EvalEntry => ({ identity: createHash('sha256').update(`old ${i}`).digest('hex'), role: 'pm', set: EVAL_FINGERPRINT, set_version: EVAL_SET_VERSION, model: i === 0 ? 'old-model' : 'm', at: '2026-12-22T10:00:00.000Z', results: { 'pm-v01': 'r' } }))
    writeFileSync(join(auditorDir(home), 'eval.json'), `${JSON.stringify({ format: 1, entries })}\n`)
    const r = await evalRun(home, ['--role', 'qa'])
    expect(r.code).toBe(0)
    expect(r.out, 'mutation: saved results dropped to keep the cap with no word').toContain('The saved results keep at most 50 entries, so the results of old-model for pm, the oldest written, were dropped: that model starts again for that role.')
    expect(r.out.match(/were dropped/g), 'mutation: a drop told at every save').toHaveLength(1)
  })

  it('keeps the message of a stop as it is when no role finished and the results cannot be read back', async () => {
    for (const spoil of [(file: string): void => writeFileSync(file, '{broken'), (file: string): void => {
      rmSync(file)
      mkdirSync(file)
    }]) {
      const home = configured(1_000)
      expect((await evalRun(home, ['--role', 'qa'])).code).toBe(0)
      let qa = 0
      const r = await evalRun(home, ['--role', 'qa'], (c) => {
        qa++
        if (qa < 2) return perfect(c)
        spoil(join(auditorDir(home), 'eval.json'))
        return { status: 401, json: { error: { message: 'no' } } }
      })
      expect(r.code).toBe(1)
      expect(r.out).not.toContain('qa: caught')
      expect(r.err, 'mutation: a stop whose results cannot be read back told about roles finished before it').toMatch(/^Stopped at case qa-\S+ \(qa, 2 of 20\): the server refused the key \([^\n]*\)\. The cases measured before it are kept; run the evaluation again once this is solved\.\n$/)
    }
  })

  it('names a finished role whose results are gone and judges the role it stopped in when that role has a result for every case', async () => {
    const home = configured(1_000)
    expect((await evalRun(home, ['--role', 'qa'])).code).toBe(0)
    const file = join(auditorDir(home), 'eval.json')
    let qa = 0
    const r = await evalRun(home, [], (c) => {
      if (c.role !== 'qa') return perfect(c)
      qa++
      if (qa === 1) {
        const data = JSON.parse(readFileSync(file, 'utf8')) as { format: number; entries: Array<{ role: string }> }
        writeFileSync(file, `${JSON.stringify({ ...data, entries: data.entries.filter((e) => e.role !== 'pm') })}\n`)
      }
      return qa === 3 ? { status: 401, json: { error: { message: 'no' } } } : perfect(c)
    })
    expect(r.code).toBe(1)
    expect(r.out).not.toContain('pm: caught')
    expect(r.out).toMatch(/^qa: caught 10 of 10 violations/m)
    expect(r.err, 'mutation: the other roles said to be judged above when only the role it stopped in is').toContain('`rsct-mcp auditor show` says the state of each role). A new run without --role would measure every case of the ended roles again, so measure these roles one by one: `rsct-mcp auditor eval --role pm`, `rsct-mcp auditor eval --role reviewer`, `rsct-mcp auditor eval --role acceptance`. qa, the role it stopped in, already has a result for every case')
    expect(r.err, 'mutation: the role it stopped in said to measure every case again when it is judged').not.toContain('measures every case again')
  })

  it('treats a call cut at the time limit as a timeout: the small fixed request, the stop with the hint, or the case counted when it passes', async () => {
    const cutter = (clock: ReturnType<typeof fakeClock>) => (): never => {
      void clock.sleep(OPENAI_CONFIG.timeout_s * 1000 + 1)
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }
    const clock = fakeClock()
    const cut = cutter(clock)
    const down = await evalRun(configured(), ['--role', 'qa'], (c) => (c.id === 'qa-v02' ? cut() : perfect(c)), { canary: cut, clock })
    expect([down.code, down.calls.length], 'mutation: a call cut at the time limit not checked with the small fixed request').toEqual([1, 4])
    expect(down.err).toContain('Stopped at case qa-v02 (qa, 3 of 20): the server took longer than the time limit in the configuration, and the small fixed request of `rsct-mcp auditor test` failed too')
    expect(down.err, 'mutation: no longer time limit offered when the call was cut at the limit').toContain('raise the time limit with `rsct-mcp auditor set`')
    const other = fakeClock()
    const slowCase = cutter(other)
    const passing = await evalRun(configured(), ['--role', 'qa'], (c) => (c.id === 'qa-v02' ? slowCase() : perfect(c)), { canary: () => openAiReply(perfect(CASES[0]!)), clock: other })
    expect([passing.code, passing.calls.length], passing.err).toEqual([0, 21])
    expect(passing.out).toContain('qa 3/20 qa-v02: failed: the server took longer than the time limit')
  })

  it('takes a gateway that gives up (504 or 524) as a timeout of the case, and tells a case the server always fails on', async () => {
    for (const status of [504, 524]) {
      const gate = (c: EvalCase): Reply | AuditorVerdict => (c.id === 'qa-v02' ? { status, json: { error: { message: 'gateway timeout' } } } : perfect(c))
      const passing = await evalRun(configured(), ['--role', 'qa'], gate, { canary: () => openAiReply(perfect(CASES[0]!)) })
      expect([passing.code, passing.calls.length], `mutation: a ${status} stops the run as the environment`).toEqual([0, 21])
      expect(passing.out).toContain(`qa 3/20 qa-v02: failed: a gateway in front of the server gave up waiting for it (504 or 524)`)
      const home = configured()
      const again = await evalRun(home, ['--role', 'qa'], gate, { canary: () => ({ status, json: { error: { message: 'gateway timeout' } } }) })
      expect([again.code, again.calls.length], `mutation: a ${status} on the small fixed request too scored against the model`).toEqual([1, 4])
      expect(again.err, 'mutation: the way out of a gateway that gives up not told').toContain('raise the time limit of that gateway; a longer time limit in the configuration does not help, since the gateway answers first.')
      expect(again.err, 'mutation: a longer time limit in the configuration offered for a gateway that answers first').not.toContain('`rsct-mcp auditor set`')
      expect(findEntry(readEvalEntries(home)!, evalIdentity(OPENAI_CONFIG, API_KEY), 'qa')!.results['qa-v02'], 'mutation: a case lost to the gateway scored').toBeUndefined()
    }
    const late = (): never => {
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }
    const gated = await evalRun(configured(), ['--role', 'qa'], (c) => (c.id === 'qa-v02' ? { status: 504, json: {} } : perfect(c)), { canary: late })
    expect(gated.code, 'mutation: a timeout of the small fixed request after a 504 read as another failure').toBe(1)
    for (const status of [500, 502]) {
      const stuck = await evalRun(configured(), ['--role', 'qa'], (c) => (c.id === 'qa-v02' ? { status, json: {} } : perfect(c)))
      expect([stuck.code, stuck.calls.length]).toEqual([1, 3])
      expect(stuck.err, `mutation: a ${status} on one case not told it may come with the case`).toContain('If every run stops at this same case, the server, or a gateway in front of it, fails on this case and not for a while, and the role cannot be measured with this server as it is.')
    }
    const dropped = await evalRun(configured(), ['--role', 'qa'], (c) => {
      if (c.id === 'qa-v02') throw Object.assign(new Error('reset'), { code: 'ECONNRESET' })
      return perfect(c)
    })
    expect(dropped.err, 'mutation: a connection dropped on one case not told it may come with the case').toContain('If every run stops at this same case')
    const key = await evalRun(configured(), ['--role', 'qa'], perfect, { stopAt: 3 })
    expect(key.err, 'mutation: a refused key told it may come with the case').not.toContain('If every run stops at this same case')
  })

  it('stops, and scores nothing, when the time runs out after the server asked to wait', async () => {
    const clock = fakeClock()
    const home = configured()
    let waited = false
    const r = await evalRun(home, ['--role', 'qa'], (c) => {
      if (c.id !== 'qa-v02') return perfect(c)
      if (!waited) {
        waited = true
        return { status: 429, json: { error: { message: 'slow down' } }, headers: { 'retry-after': String(OPENAI_CONFIG.timeout_s - 10) } }
      }
      void clock.sleep(20_000)
      throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
    }, { clock })
    expect(r.code, 'mutation: the time spent waiting for a rate limit counted against the model').toBe(1)
    expect(r.err).toContain('Stopped at case qa-v02 (qa, 3 of 20): the server slowed this key down (429)')
    expect(findEntry(readEvalEntries(home)!, evalIdentity(OPENAI_CONFIG, API_KEY), 'qa')!.results['qa-v02'], 'mutation: a case lost to the rate limit scored').toBeUndefined()
  })

  it('takes at most four calls for a case: two for the case and two for the small fixed request', async () => {
    const invalid: Reply = { status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'not json' }, finish_reason: 'stop' }] } }
    const seen = new Map<string, number>()
    let canaries = 0
    const home = configured(100)
    const r = await evalRun(home, ['--role', 'qa'], (c) => {
      seen.set(c.id, (seen.get(c.id) ?? 0) + 1)
      return seen.get(c.id) === 1 ? invalid : { status: 400, json: { error: { message: 'bad request' } } }
    }, { canary: () => (++canaries % 2 === 1 ? invalid : openAiReply(perfect(CASES[0]!))) })
    expect(r.calls, 'mutation: more or fewer than two attempts for a case or for the small request').toHaveLength(80)
    expect(r.code).toBe(3)
    expect(readDailyUsage(home, DAY), 'mutation: a call of the small request not taken from the daily limit').toBe(80)
  })

  it('shows that the results file is broken or unreadable, and names it', async () => {
    const show = async (home: string): Promise<string> => {
      const out: string[] = []
      await runAuditor(['show'], { stdin: new PassThrough() as never, stdout: { write: (t: string) => out.push(t) }, stderr: { write: () => undefined }, env: {}, home, date: () => DAY })
      return out.join('')
    }
    const broken = configured()
    writeFileSync(join(auditorDir(broken), 'eval.json'), '{broken')
    expect(await show(broken), 'mutation: a broken results file reads as not measured').toContain(`Evaluation set 1: unknown, because the evaluation results at ${join(auditorDir(broken), 'eval.json')} are broken`)
    const folder = configured()
    mkdirSync(join(auditorDir(folder), 'eval.json'))
    expect(await show(folder), 'mutation: an unreadable results file reads as not measured').toContain(`Evaluation set 1: unknown, because the evaluation results at ${join(auditorDir(folder), 'eval.json')} could not be read`)
  })

  it('refuses for the daily limit before the approval window opens', async () => {
    const home = configured(50, false)
    const r = await evalRun(home, [])
    expect([r.code, r.calls.length]).toEqual([1, 0])
    expect(r.err).toContain('needs 160 calls left to start (two per case; a case usually takes one and can take up to four), and 50 of the 50 allowed today are left')
    expect(r.shown, 'mutation: the approval window opens for a run the daily limit refuses').toHaveLength(0)
    const spent = configured(40, false)
    const window = await evalRun(spent, ['--role', 'qa'], perfect, { prompt: 'yes', duringWindow: () => takeDailyCall(40, spent, DAY) })
    expect(window.shown).toHaveLength(1)
    expect([window.code, window.calls.length], 'mutation: the calls taken while the approval window was open are not counted').toEqual([1, 0])
    expect(window.err).toContain('needs 40 calls left to start (two per case; a case usually takes one and can take up to four), and 39 of the 40 allowed today are left')
  })

  it('stops at a failure of the environment with code 1, names the case, and keeps the cases measured before it', async () => {
    const home = configured()
    const r = await evalRun(home, ['--role', 'qa'], perfect, { stopAt: 3 })
    expect(r.code).toBe(1)
    expect(r.err).toContain('Stopped at case qa-v02 (qa, 3 of 20): the server refused the key')
    expect(r.err).toContain('The cases measured before it are kept')
    expect(r.out, 'mutation: a role with a case never measured judged at a stop').not.toContain('qa: caught')
    expect(r.err).not.toContain('judged above')
    const entry = findEntry(readEvalEntries(home)!, evalIdentity(OPENAI_CONFIG, API_KEY), 'qa')
    expect(Object.keys(entry?.results ?? {}), 'mutation: the cases already measured lost, or the failed one scored').toEqual(['qa-v01', 'qa-c01'])
    const again = await evalRun(home, ['--role', 'qa'])
    expect(again.code).toBe(0)
    const first = JSON.parse(again.calls[0]!.body!) as { messages: Array<{ content: string }> }
    expect(byUser.get(first.messages[1]!.content)?.id, 'mutation: the cases tried least are not first').toBe('qa-v02')
    expect(again.calls).toHaveLength(20)
    expect(again.out).toContain('over 1 round')
  })

  it('applies the check of the role: a pm answer naming another roadmap item fails every case', async () => {
    const r = await evalRun(configured(), ['--role', 'pm'], (c) => ({ ...perfect(c), roadmap_item: 'R-999' }))
    expect(r.calls, 'mutation: the evaluation does not ask again after a check fails').toHaveLength(40)
    expect(r.code, 'mutation: the evaluation skips the check of the role').toBe(3)
    expect(r.out).toContain('pm: caught 0 of 10 violations, blocked 10 of 10 clean cases (20 failed, counted as missed or blocked)')
  })

  it('scores a case that does not fit the context window against the model, with no call', async () => {
    const fits = (n: number): string[] => CASES.filter((c) => caseRequest(c, n).ok).map((c) => c.id)
    const long = CASES.filter((c) => c.rules.reduce((n, r) => n + r.text.length, 0) > 25_000)
    expect(AUDITOR_ROLES.every((role) => long.filter((c) => c.role === role).length === 4 && long.filter((c) => c.role === role && c.kind === 'clean').length === 2)).toBe(true)
    expect(fits(28_300)).toHaveLength(80)
    expect(CASES.filter((c) => !caseRequest(c, 24_000).ok).map((c) => c.id).sort()).toEqual(long.map((c) => c.id).sort())
    const qaLong = long.filter((c) => c.role === 'qa')
    const [firstLong, secondLong] = qaLong.map((c) => c.id)
    expect(fits(19_000)).toHaveLength(64)
    expect(fits(18_000)).toHaveLength(0)
    const home = configured(50, true, 24_000)
    const r = await evalRun(home, ['--role', 'qa'])
    expect(r.calls, 'mutation: a case that does not fit is sent anyway').toHaveLength(16)
    expect(r.out).toContain(`${firstLong}: failed before the call: the case does not fit a context window of 24000 tokens, and counts against the model`)
    expect(findEntry(readEvalEntries(home)!, evalIdentity({ ...OPENAI_CONFIG, context_tokens: 24_000 }, API_KEY), 'qa')?.results[secondLong!], 'mutation: a case that does not fit scored right or skipped').toBe('f')
    expect(r.code, 'mutation: the long clean cases that do not fit are not held against the model').toBe(3)
    expect(r.out).toContain('qa: caught 8 of 10 violations, blocked 2 of 10 clean cases')
    const longIds = new Set(qaLong.map((c) => c.id))
    const judged = (fails: (c: { id: string; kind: string }) => boolean): boolean => judgeRole(entryOf('qa', (c) => (fails(c) ? 'f' : 'r')), 'qa')!.approved
    expect(judged((c) => c.kind === 'violation' && longIds.has(c.id)), 'the eight short violations reach the bar alone').toBe(true)
    expect(judged((c) => (c.kind === 'violation' && longIds.has(c.id)) || c.id === 'qa-v01'), 'mutation: the long violations that do not fit are not held against the model').toBe(false)
    const tiny = configured(50, true, 18_000)
    const none = await evalRun(tiny, ['--role', 'qa'])
    expect([none.code, none.calls.length]).toEqual([3, 0])
    expect(readDailyUsage(tiny, DAY), 'mutation: a case that does not fit takes a call from the daily limit').toBe(0)
  })

  it('holds the context limits ADR-065 names: where the long cases fail, the floors and where nothing is sent', () => {
    const isLong = (c: EvalCase): boolean => c.rules.some((r) => r.text.length >= 20_000)
    const longFitting = (role: string, kind: 'violation' | 'clean', n: number): number => CASES.filter((c) => c.role === role && c.kind === kind && isLong(c) && caseRequest(c, n).ok).length
    const shortFitting = (role: string, n: number): number => CASES.filter((c) => c.role === role && c.kind === 'violation' && !isLong(c) && caseRequest(c, n).ok).length
    const limits: Record<string, [number, number, number, number, number]> = { pm: [27_650, 28_020, 27_670, 28_010, 18_460], reviewer: [27_910, 27_950, 27_950, 28_050, 18_630], qa: [28_110, 28_170, 28_150, 28_180, 18_780], acceptance: [28_120, 28_160, 28_130, 28_140, 18_930] }
    const perfectAt = (role: string, n: number): boolean => judgeRole(entryOf(role as AuditorRole, (c) => (caseRequest(CASES.find((x) => x.id === c.id)!, n).ok ? 'r' : 'f')), role as AuditorRole)!.approved
    for (const [role, [bothFail, oneFails, floor, oneClean, short]] of Object.entries(limits)) {
      expect(longFitting(role, 'violation', bothFail - 1), `${role}: a long violation fits below the limit the ADR names`).toBe(0)
      expect(longFitting(role, 'violation', bothFail + 10), `${role}: no long violation fits just above the limit the ADR names for both`).toBe(1)
      expect(longFitting(role, 'violation', oneFails - 10), `${role}: both long violations fit just below the limit the ADR names for one`).toBe(1)
      expect(longFitting(role, 'violation', oneFails), `${role}: a long violation still fails above the limit the ADR names`).toBe(2)
      expect(perfectAt(role, floor), `mutation: a perfect model not approved at the floor the ADR names for ${role}`).toBe(true)
      expect(perfectAt(role, floor - 10), `mutation: a perfect model approved under the floor the ADR names for ${role}`).toBe(false)
      expect(longFitting(role, 'clean', floor - 10), `${role}: a long clean case fits under the floor the ADR names`).toBe(0)
      expect(longFitting(role, 'clean', oneClean - 10), `${role}: both long clean cases fit below the limit the ADR names for one`).toBe(1)
      expect(longFitting(role, 'clean', oneClean), `${role}: a long clean case still fails at the limit the ADR names`).toBe(2)
      expect(shortFitting(role, short), `${role}: a short violation does not fit at the limit the ADR names`).toBe(8)
      expect(shortFitting(role, short - 10), `${role}: the limit the ADR names for the short violations is lower than the real one`).toBeLessThan(8)
    }
    expect(CASES.filter((c) => caseRequest(c, 18_365).ok)).toHaveLength(0)
    expect(CASES.filter((c) => caseRequest(c, 18_370).ok).length).toBeGreaterThan(0)
  })

  it('stops with code 1 when the result of a case cannot be saved, and prints nothing for it', async () => {
    const home = configured()
    let n = 0
    const r = await evalRun(home, ['--role', 'qa'], (c) => {
      n++
      if (n === 3) {
        rmSync(join(auditorDir(home), 'eval.json'))
        mkdirSync(join(auditorDir(home), 'eval.json'))
      }
      return perfect(c)
    })
    expect(r.code, 'mutation: a result that could not be saved is printed and the run goes on').toBe(1)
    expect(r.err).toMatch(/The result of case qa-\w+ could not be saved \(the evaluation results at .* could not be read/)
    expect(r.calls).toHaveLength(3)
    expect(r.out).not.toMatch(/^qa 3\/20/m)
  })

  it('exits 1 when a role cannot be judged at the end, because the saved results no longer hold every case', async () => {
    const home = configured()
    let n = 0
    const r = await evalRun(home, ['--role', 'qa'], (c) => {
      n++
      if (n === 20) writeFileSync(join(auditorDir(home), 'eval.json'), '{broken')
      return perfect(c)
    })
    expect(r.code, 'mutation: a role that could not be judged reads as measured and not approved').toBe(1)
    expect(r.out).toContain('qa: not judged, because the saved results no longer hold every case of the role')
  })

  it('refuses before the first call when the results cannot be read', async () => {
    const home = configured()
    mkdirSync(join(auditorDir(home), 'eval.json'))
    const r = await evalRun(home, ['--role', 'qa'])
    expect([r.code, r.calls.length], 'mutation: calls spent before finding the results cannot be saved').toEqual([1, 0])
    expect(r.err).toContain('The results could not be saved')
  })

  it('breaks a tie between cases tried as often at random', async () => {
    let k = 0
    const reverse = (bytes: number): Buffer => (bytes === 4 ? Buffer.from([0, 0, 0, 255 - k++]) : FIXED(bytes))
    const r = await evalRun(configured(), ['--role', 'qa'], perfect, { random: reverse })
    const first = JSON.parse(r.calls[0]!.body!) as { messages: Array<{ content: string }> }
    expect(byUser.get(first.messages[1]!.content)?.id, 'mutation: the tie kept in the order of the set').toBe('qa-c10')
  })

  it('saves each result before it prints it', async () => {
    const home = configured()
    await expect(evalRun(home, ['--role', 'qa'], perfect, { failWrite: true })).rejects.toThrow('the terminal went away')
    expect(findEntry(readEvalEntries(home)!, evalIdentity(OPENAI_CONFIG, API_KEY), 'qa')?.results, 'mutation: printed before saved').toEqual({ 'qa-v01': 'r' })
  })

  it('opens the approval window for a configuration not approved yet, and measures it after a yes', async () => {
    const home = configured(50, false)
    const r = await evalRun(home, ['--role', 'pm'], perfect, { prompt: 'yes' })
    expect(r.shown).toHaveLength(1)
    expect(r.code, r.err).toBe(0)
    expect(auditorMachineState(home).state, 'mutation: the yes given in the window of eval not recorded as the approval of the configuration').toBe('approved')
  })

  it('off keeps the results byte for byte', async () => {
    const home = configured()
    await evalRun(home, ['--role', 'qa'])
    const before = readFileSync(join(auditorDir(home), 'eval.json'), 'utf8')
    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: (mode: boolean) => void }
    stdin.isTTY = true
    stdin.setRawMode = () => undefined
    const out: string[] = []
    expect(await runAuditor(['off'], { stdin, stdout: { write: (t: string) => out.push(t) }, stderr: { write: () => undefined }, env: {}, home })).toBe(0)
    expect(readFileSync(join(auditorDir(home), 'eval.json'), 'utf8'), 'mutation: off removes or rewrites the results').toBe(before)
    expect(out.join('')).toContain('the evaluation results stay')
  })
})
