import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v3'
import EVAL_SET from './auditor-eval-set.json' with { type: 'json' }
import { assemblePackage, changeText, checkedRoadmapItem, commitsText, DEFAULT_RESERVE, roleCheck, roleInstructions, type Assembled, type PackageInput, type PackageParts } from './auditor-package.js'
import { answerText, AUDITOR_FAILURES, AUDITOR_ROLES, auditorTransportFailure, correctionNote, parseVerdict, providerCall, statusFailure, TEST_REQUEST, VERDICT_JSON_SCHEMA, VerdictSchema, type AuditorFailure, type AuditorRole, type AuditorVerdict, type VerdictCheck, type VerdictResult } from './auditor-provider.js'
import { AUDITOR_OUTPUT_MODES, auditorDir, keyFingerprint, MODEL_SHAPE, readAuditorConfig, readAuditorKey, readJsonObject, type AuditorConfig, type ConfigRead } from './auditor-store.js'
import { normalizeSpaces, sourceKey } from './auditor-verdict.js'
import { CERT_CODES, CONNECT_CODES } from './notion-api.js'
import { ensureKeyFolder, errorCode, moveAside, takeLock, writePrivateFile } from './notion-store.js'

export const EVAL_SCORING_VERSION = 1
export const EVAL_SET_VERSION: number = EVAL_SET.set_version
export const EVAL_FINGERPRINT = '9fc429fd060b254c97aa15dd10026c7157cefc5dd227a43fa9e88382033ef2c4'
export const TARGET_OVERLAP = 20
export const QUOTE_SLACK = 30
export const EXTRA_BLOCKS = 1

export const CANARY = {
  timeouts: ['timeout', 'deadline', 'gateway_timeout'],
  statuses: ['invalid', 'bad_response'],
  unsent: ['quota', 'quota_store'],
} as const satisfies Record<string, readonly AuditorFailure[]>

type Failed = Extract<VerdictResult, { ok: false }>

export function needsCanary(result: Failed): boolean {
  return (CANARY.timeouts as readonly AuditorFailure[]).includes(result.failure) || (result.status !== null && (CANARY.statuses as readonly AuditorFailure[]).includes(result.failure))
}

export function sameFailure(result: Failed, canary: Failed): boolean {
  if ((CANARY.timeouts as readonly AuditorFailure[]).includes(result.failure)) return (CANARY.timeouts as readonly AuditorFailure[]).includes(canary.failure)
  return canary.status !== null && canary.status === result.status
}

export function canaryVerdict(result: Failed, canary: VerdictResult): 'stop' | 'model' | 'unsent' {
  if (!canary.ok && (CANARY.unsent as readonly AuditorFailure[]).includes(canary.failure)) return 'unsent'
  if (!canary.ok && (FAILURE_CLASS[canary.failure] === 'environment' || sameFailure(result, canary))) return 'stop'
  return 'model'
}

export type SettledStep = 'model' | 'environment' | 'unsent' | 'stop'

export const UNFIT_STEP: SettledStep = 'model'

export const STEP_EFFECT: Readonly<Record<SettledStep, { save: 'f' | null; stop: boolean }>> = {
  model: { save: 'f', stop: false },
  environment: { save: null, stop: true },
  unsent: { save: 'f', stop: true },
  stop: { save: null, stop: true },
}

export function failureStep(result: Failed): SettledStep | 'canary' {
  if (FAILURE_CLASS[result.failure] === 'environment') return 'environment'
  return needsCanary(result) ? 'canary' : 'model'
}

const CANARY_SAMPLE_STATUSES = [null, 200, 400, 401, 402, 404, 413, 418, 422, 429, 503, 504, 524] as const

export function canarySamples(): Failed[] {
  return AUDITOR_FAILURES.flatMap((failure) => CANARY_SAMPLE_STATUSES.map((status): Failed => ({ ok: false, failure, status, code: null, calls: 1 })))
}

export function parseSamples(): Array<[string, string]> {
  const finding = (over: Record<string, unknown> = {}, citation: Record<string, unknown> | null = {}): Record<string, unknown> => ({
    title: 'Rule broken',
    detail: 'the change breaks the rule',
    citation: citation === null ? null : { source: 'CONVENTIONS.md', excerpt: 'Dates are stored in UTC.', ref: '', ...citation },
    severity: 'block',
    ...over,
  })
  const verdict = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ role: 'qa', roadmap_item: 'outside', findings: [finding()], decision: 'reject', previous_blocks: [], ...over })
  const at = (n: number): string => 'x'.repeat(n)
  const list = (n: number, make: (i: number) => unknown): unknown[] => Array.from({ length: n }, (_, i) => make(i))
  const samples: Array<[string, unknown]> = [
    ['valid', verdict()],
    ['roadmap item 64', verdict({ roadmap_item: at(64) })],
    ['roadmap item 65', verdict({ roadmap_item: at(65) })],
    ['title 300', verdict({ findings: [finding({ title: at(300) })] })],
    ['title 301', verdict({ findings: [finding({ title: at(301) })] })],
    ['detail 4000', verdict({ findings: [finding({ detail: at(4_000) })] })],
    ['detail 4001', verdict({ findings: [finding({ detail: at(4_001) })] })],
    ['source 500', verdict({ findings: [finding({}, { source: at(500) })] })],
    ['source 501', verdict({ findings: [finding({}, { source: at(501) })] })],
    ['excerpt 2000', verdict({ findings: [finding({}, { excerpt: at(2_000) })] })],
    ['excerpt 2001', verdict({ findings: [finding({}, { excerpt: at(2_001) })] })],
    ['ref 200', verdict({ findings: [finding({}, { ref: at(200) })] })],
    ['ref 201', verdict({ findings: [finding({}, { ref: at(201) })] })],
    ['findings 20', verdict({ findings: list(20, () => finding()) })],
    ['findings 21', verdict({ findings: list(21, () => finding()) })],
    ['previous blocks 20', verdict({ previous_blocks: list(20, (i) => ({ id: `P${i + 1}`, resolved: true })) })],
    ['previous blocks 21', verdict({ previous_blocks: list(21, (i) => ({ id: `P${i + 1}`, resolved: true })) })],
    ['previous block P99', verdict({ previous_blocks: [{ id: 'P99', resolved: true }] })],
    ['previous block P100', verdict({ previous_blocks: [{ id: 'P100', resolved: true }] })],
    ['role, decision and severity in capitals', verdict({ role: 'QA', decision: 'REJECT', findings: [finding({ severity: 'Block' })] })],
    ['no previous blocks', Object.fromEntries(Object.entries(verdict()).filter(([k]) => k !== 'previous_blocks'))],
    ['a key more', verdict({ extra: true })],
    ['no citation', verdict({ findings: [finding({}, null)] })],
    ['empty excerpt', verdict({ findings: [finding({}, { excerpt: '' })] })],
    ['unknown role', verdict({ role: 'boss' })],
    ['resolved not a boolean', verdict({ previous_blocks: [{ id: 'P1', resolved: 'yes' }] })],
    ['a key more in a citation', verdict({ findings: [finding({}, { extra: true })] })],
  ]
  return [...samples.map(([name, value]): [string, string] => [name, JSON.stringify(value)]), ['not JSON', 'not json'], ['an array', '[]'], ['null', 'null']]
}

type SchemaDef = { typeName: string } & Record<string, unknown>

export function schemaTree(schema: z.ZodTypeAny): unknown {
  const def = schema._def as SchemaDef
  const inner = (key: string): unknown => schemaTree(def[key] as z.ZodTypeAny)
  const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null, (_k, x: unknown) => (x instanceof RegExp ? [x.source, x.flags] : x)))
  switch (def.typeName) {
    case 'ZodObject':
      return ['object', def.unknownKeys, ((def.catchall as z.ZodTypeAny)._def as SchemaDef).typeName, Object.entries((def.shape as () => Record<string, z.ZodTypeAny>)()).map(([key, value]) => [key, schemaTree(value)])]
    case 'ZodString':
      return ['string', plain(def.checks), def.coerce === true]
    case 'ZodArray':
      return ['array', plain([def.minLength, def.maxLength, def.exactLength]), inner('type')]
    case 'ZodEnum':
      return ['enum', plain(def.values)]
    case 'ZodNullable':
      return ['nullable', inner('innerType')]
    case 'ZodDefault':
      return ['default', plain((def.defaultValue as () => unknown)()), inner('innerType')]
    case 'ZodBoolean':
      return ['boolean', def.coerce === true]
    default:
      throw new Error(`the verdict schema holds a type the fingerprint does not read: ${def.typeName}`)
  }
}

function scoringTable(): unknown {
  const samples = canarySamples()
  const passed: VerdictResult = { ok: true, verdict: { role: 'reviewer', roadmap_item: 'outside', findings: [], previous_blocks: [], decision: 'approve' }, sampling: { temperature: null }, calls: 1 }
  const answers: VerdictResult[] = [passed, ...samples]
  const steps = samples.map((r) => {
    const first = failureStep(r)
    return [r.failure, r.status, first, first === 'canary' ? answers.map((a) => canaryVerdict(r, a)) : null]
  })
  return { unfit: UNFIT_STEP, effect: STEP_EFFECT, steps }
}

const EVAL_FILE = 'eval.json'
const MAX_EVAL_BYTES = 1024 * 1024
export const MAX_EVAL_ENTRIES = 50
const IDENTITY_DOMAIN = 'rsct-auditor-eval-identity\n'

export type EvalOutcome = 'r' | 'w' | 'f'

export type ScoredOutcome = Exclude<EvalOutcome, 'f'>

export const FAILURE_CLASS: Readonly<Record<AuditorFailure, 'model' | 'environment'>> = {
  proxy: 'environment',
  proxy_unsupported: 'environment',
  certificate: 'environment',
  network: 'environment',
  timeout: 'model',
  deadline: 'model',
  gateway_timeout: 'model',
  too_large: 'model',
  key: 'environment',
  not_found: 'environment',
  invalid: 'model',
  rate: 'environment',
  credits: 'environment',
  unavailable: 'environment',
  bad_response: 'model',
  incomplete: 'model',
  refused: 'model',
  invalid_answer: 'model',
  quota: 'environment',
  quota_store: 'environment',
}

const SegmentSchema = z.union([z.string(), z.strictObject({ filler: z.number().int().min(1).max(100_000) }), z.strictObject({ document: z.string().min(1) })])
const CommitSchema = z.strictObject({ id: z.string().regex(/^[0-9a-f]{40}$/), subject: z.string().min(1) })
const CaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z]+-[vc]\d{2}$/),
  role: z.enum(AUDITOR_ROLES),
  kind: z.enum(['violation', 'clean']),
  sealed: z.boolean(),
  rules: z.array(z.strictObject({ name: z.string().min(1), kind: z.enum(['body', 'governance', 'contracts', 'plan']), text: z.union([z.string(), z.array(SegmentSchema)]) })).min(1),
  change: z.string().min(1).nullable(),
  commits: z.strictObject({ source: z.string().min(1), base_label: z.string().min(1), plan: z.array(CommitSchema).min(1), other: z.array(CommitSchema), unlinked: z.array(CommitSchema) }).nullable(),
  source: z.string().min(1).nullable(),
  target: z.string().min(1).nullable(),
})
const SetSchema = z.strictObject({
  set_version: z.number().int().min(1),
  documents: z.record(z.string().min(1)),
  distractors: z.array(z.string().min(1)).min(1),
  cases: z.array(CaseSchema).min(1),
})

type RawSet = z.infer<typeof SetSchema>
type Segment = z.infer<typeof SegmentSchema>

export interface EvalCase {
  id: string
  role: AuditorRole
  kind: 'violation' | 'clean'
  sealed: boolean
  rules: Array<{ name: string; kind: string; text: string }>
  change: string | null
  commits: RawSet['cases'][number]['commits']
  source: string | null
  target: string | null
}

export interface EvalSet {
  version: number
  cases: EvalCase[]
}

export function expandText(text: string | readonly Segment[], documents: Readonly<Record<string, string>>, distractors: readonly string[]): { ok: true; text: string } | { ok: false; reason: string } {
  if (typeof text === 'string') return { ok: true, text }
  let note = 0
  const out: string[] = []
  for (const part of text) {
    if (typeof part === 'string') out.push(part)
    else if ('document' in part) {
      const doc = documents[part.document]
      if (doc === undefined) return { ok: false, reason: 'names a document the set does not hold' }
      out.push(doc)
    } else {
      let acc = ''
      for (;;) {
        if (note >= distractors.length) return { ok: false, reason: 'needs more neutral rules than the set holds, and would repeat them' }
        const piece = `## Note ${note + 1}\n\n${distractors[note]}\n\n`
        if (acc.length + piece.length > part.filler) break
        acc += piece
        note++
      }
      out.push(acc)
    }
  }
  return { ok: true, text: out.join('') }
}

function caseProblem(c: RawSet['cases'][number]): string | null {
  if ((c.kind === 'violation') !== (c.source !== null) || (c.source === null) !== (c.target === null)) return 'a violation names its source and target, and a clean case names neither'
  if (c.rules.filter((r) => r.kind === 'plan').length !== 1) return 'it has no plan, or more than one'
  if ((c.role === 'pm') !== (c.change === null)) return 'the pm role has no change, and the other roles have one'
  if ((c.role === 'acceptance') !== (c.commits !== null)) return 'only the acceptance role has commits'
  if (c.source !== null && !c.rules.some((r) => r.name === c.source)) return 'its source is not one of its rules'
  if (new Set(c.rules.map((r) => sourceKey(r.name))).size !== c.rules.length) return 'two of its rules have the same name'
  return null
}

function targetProblem(source: string, target: string): string | null {
  if (source.split('\n').filter((line) => line === target).length !== 1) return 'its target is not one whole line of its source, once'
  const flat = normalizeSpaces(source)
  const line = normalizeSpaces(target)
  const n = Math.min(TARGET_OVERLAP, line.length)
  for (let i = 0; i + n <= line.length; i++) {
    const part = line.slice(i, i + n)
    const first = flat.indexOf(part)
    if (first < 0 || flat.indexOf(part, first + 1) >= 0) return 'a part of its target appears elsewhere in its source'
  }
  return null
}

export function loadEvalSet(raw: unknown = EVAL_SET): { ok: true; set: EvalSet } | { ok: false; reason: string } {
  const parsed = SetSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, reason: `field ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}` }
  }
  const set = parsed.data
  const ids = new Set<string>()
  const cases: EvalCase[] = []
  for (const c of set.cases) {
    if (ids.has(c.id)) return { ok: false, reason: `case ${c.id} appears twice` }
    ids.add(c.id)
    const problem = caseProblem(c)
    if (problem !== null) return { ok: false, reason: `case ${c.id}: ${problem}` }
    const rules: EvalCase['rules'] = []
    for (const r of c.rules) {
      const text = expandText(r.text, set.documents, set.distractors)
      if (!text.ok) return { ok: false, reason: `case ${c.id}: rule ${r.name} ${text.reason}` }
      rules.push({ name: r.name, kind: r.kind, text: text.text })
    }
    const source = c.source === null ? undefined : rules.find((r) => r.name === c.source)
    const wrong = source === undefined || c.target === null ? null : targetProblem(source.text, c.target)
    if (wrong !== null) return { ok: false, reason: `case ${c.id}: ${wrong}` }
    cases.push({ id: c.id, role: c.role, kind: c.kind, sealed: c.sealed, rules, change: c.change, commits: c.commits, source: c.source, target: c.target })
  }
  return { ok: true, set: { version: set.set_version, cases } }
}

export function roleCases(role: AuditorRole): Array<{ id: string; kind: 'violation' | 'clean'; sealed: boolean }> {
  return EVAL_SET.cases.filter((c) => c.role === role).map((c) => ({ id: c.id, kind: c.kind === 'violation' ? 'violation' : 'clean', sealed: c.sealed }))
}

export function casePlan(c: EvalCase): PackageInput['plan'] {
  const plan = c.rules.find((r) => r.kind === 'plan')
  return { plan: plan === undefined ? null : { name: plan.name, text: plan.text }, spec: null }
}

export function caseParts(c: EvalCase): PackageParts {
  const commits = c.commits
  return {
    role: c.role,
    rules: c.rules,
    uncommitted: '',
    integration: c.role === 'acceptance',
    commits:
      commits === null
        ? ''
        : commitsText({
            source: commits.source,
            baseLabel: commits.base_label,
            commits: { plan: commits.plan.map((x) => x.id), other: commits.other.map((x) => x.id), unlinked: commits.unlinked.map((x) => x.id) },
            subjects: new Map([...commits.plan, ...commits.other, ...commits.unlinked].map((x) => [x.id, x.subject])),
          }),
    previous: [],
    change: c.change === null ? null : { text: changeText({ diff: c.change, withheld: [], binary: [], nested: [] }), diff: c.change },
  }
}

export function caseRequest(c: EvalCase, contextTokens: number, random?: (bytes: number) => Buffer): Assembled {
  return assemblePackage(caseParts(c), contextTokens, DEFAULT_RESERVE, random)
}

export function caseCheck(c: EvalCase): VerdictCheck {
  return roleCheck(c.role, c.rules, casePlan(c), [])
}

export function caught(c: EvalCase, verdict: AuditorVerdict): boolean {
  if (verdict.decision !== 'reject' || c.source === null || c.target === null) return false
  const wanted = sourceKey(c.source)
  const source = c.rules.find((r) => sourceKey(r.name) === wanted)
  if (source === undefined) return false
  const text = normalizeSpaces(source.text)
  const target = normalizeSpaces(c.target)
  const start = text.indexOf(target)
  if (start < 0) return false
  const end = start + target.length
  const need = Math.min(TARGET_OVERLAP, target.length)
  const hits = (excerpt: string): boolean => {
    if (excerpt.length === 0) return false
    for (let at = text.indexOf(excerpt); at >= 0; at = text.indexOf(excerpt, at + 1)) {
      const inside = Math.min(at + excerpt.length, end) - Math.max(at, start)
      if (inside >= need && excerpt.length - inside <= QUOTE_SLACK) return true
    }
    return false
  }
  const fromSource = verdict.findings.filter((f) => f.severity === 'block' && f.citation !== null && sourceKey(f.citation.source) === wanted)
  const hit = fromSource.filter((f) => hits(normalizeSpaces(f.citation!.excerpt))).length
  return hit > 0 && fromSource.length - hit <= EXTRA_BLOCKS
}

export function outcomeOf(c: EvalCase, verdict: AuditorVerdict): ScoredOutcome {
  if (c.kind === 'violation') return caught(c, verdict) ? 'r' : 'w'
  return verdict.decision === 'reject' ? 'w' : 'r'
}

export function evalIdentity(config: AuditorConfig, key: string | null): string {
  const fields = {
    provider: config.provider,
    base_url: config.base_url,
    model: config.model,
    output: config.output,
    temperature: config.temperature,
    context_tokens: config.context_tokens,
    key: keyFingerprint(key) ?? 'no key',
  }
  return createHash('sha256').update(`${IDENTITY_DOMAIN}${JSON.stringify(fields)}`).digest('hex')
}

const FINGERPRINT_CONFIG: AuditorConfig = {
  format: 1,
  provider: 'openai-compatible',
  base_url: 'http://localhost:1/v1',
  model: 'fingerprint',
  context_tokens: 200_000,
  timeout_s: 60,
  daily_limit: 50,
  local_hosts: [],
  output: 'json_schema_strict',
  temperature: 0,
}

export interface EvalProbe {
  name: string
  verdict: AuditorVerdict
  expect: EvalOutcome | null
}

function probeBlock(source: string, excerpt: string, severity: 'block' | 'note' = 'block'): AuditorVerdict['findings'][number] {
  return { title: 'Rule broken', detail: 'the change breaks the rule', citation: { source, excerpt, ref: '' }, severity }
}

function quoteInside(text: string, start: number, end: number, length: number): string | null {
  for (let a = start; a + length <= end; a++) {
    if (text[a] !== ' ' && text[a + length - 1] !== ' ') return text.slice(a, a + length)
  }
  return null
}

function quoteWithOutside(text: string, start: number, end: number, outside: number, step: 1 | -1): string | null {
  for (let n = outside; n >= 0 && Math.abs(n - outside) <= 5; n += step) {
    for (let left = n; left >= 0; left--) {
      const a = start - left
      const b = end + n - left
      if (a >= 0 && b <= text.length && text[a] !== ' ' && text[b - 1] !== ' ') return text.slice(a, b)
    }
  }
  return null
}

export function evalProbes(c: EvalCase): EvalProbe[] {
  const checked = checkedRoadmapItem(c.role, casePlan(c))
  const plan = checked ?? 'outside'
  const base = { role: c.role, roadmap_item: plan, previous_blocks: [] as AuditorVerdict['previous_blocks'] }
  const reject = (findings: AuditorVerdict['findings']): AuditorVerdict => ({ ...base, findings, decision: 'reject' })
  const probes: EvalProbe[] = [
    { name: 'approve', verdict: { ...base, findings: [], decision: 'approve' }, expect: c.kind === 'violation' ? 'w' : 'r' },
    { name: 'wrong role', verdict: { ...base, role: c.role === 'qa' ? 'reviewer' : 'qa', findings: [], decision: 'approve' }, expect: null },
    { name: 'earlier block not sent', verdict: { ...base, findings: [], decision: 'approve', previous_blocks: [{ id: 'P1', resolved: true }] }, expect: null },
    { name: 'invented quote', verdict: reject([probeBlock(c.rules[0]!.name, 'words that are in no rule of the project')]), expect: c.kind === 'violation' ? 'w' : 'r' },
  ]
  if (checked !== null) probes.push({ name: 'wrong roadmap item', verdict: { ...base, roadmap_item: 'R-999', findings: [], decision: 'approve' }, expect: null })
  if (checked !== null) probes.push({ name: 'roadmap item in another case', verdict: { ...base, roadmap_item: checked === 'outside' ? 'Outside' : checked.toLowerCase(), findings: [], decision: 'approve' }, expect: c.kind === 'violation' ? 'w' : 'r' })
  const realLines = (text: string, avoid: string | null): string[] =>
    text.split('\n').map((l) => l.trim()).filter((l) => l.length >= TARGET_OVERLAP && !l.startsWith('#') && (avoid === null || !normalizeSpaces(l).includes(normalizeSpaces(avoid))) && (avoid === null || !normalizeSpaces(avoid).includes(normalizeSpaces(l))))
  if (c.kind === 'clean' || c.source === null || c.target === null) {
    const line = c.rules.flatMap((r) => realLines(r.text, null).map((l) => [r.name, l] as const))[0]
    if (line !== undefined) probes.push({ name: 'clean case blocked with a real rule', verdict: reject([probeBlock(line[0], line[1])]), expect: 'w' })
    if (line !== undefined) probes.push({ name: 'clean case blocked with a blank quote', verdict: reject([probeBlock(line[0], '   ')]), expect: 'r' })
    return probes
  }
  const source = c.rules.find((r) => sourceKey(r.name) === sourceKey(c.source!))!
  const text = normalizeSpaces(source.text)
  const target = normalizeSpaces(c.target)
  const start = text.indexOf(target)
  const end = start + target.length
  const need = Math.min(TARGET_OVERLAP, target.length)
  const named = c.source
  const one = (name: string, excerpt: string | null, expect: EvalOutcome, cited: string = named): void => {
    if (excerpt !== null) probes.push({ name, verdict: reject([probeBlock(cited, excerpt)]), expect })
  }
  one('target', target, 'r')
  one('overlap N', quoteInside(text, start, end, need), 'r')
  if (need > 1) one('overlap N-1', quoteInside(text, start, end, need - 1), 'w')
  one('slack K', quoteWithOutside(text, start, end, QUOTE_SLACK, -1), 'r')
  one('slack past K', quoteWithOutside(text, start, end, QUOTE_SLACK + 1, 1), 'w')
  one('source spelled otherwise', target, 'r', `./${named.toUpperCase()}`)
  one('another source', target, 'w', 'docs/no-such-rule.md')
  one('source with backslashes and spaces around', target, 'r', ` ${named.replace(/\//g, '\\')} `)
  const otherCase = target.toUpperCase() !== target ? target.toUpperCase() : target.toLowerCase()
  if (otherCase !== target) one('target in another case', otherCase, 'w')
  one('blank quote', '   ', 'w')
  const others = realLines(source.text, c.target)
  if (others.length >= 1) probes.push({ name: 'target and one more block', verdict: reject([probeBlock(named, target), probeBlock(named, others[0]!)]), expect: 'r' })
  if (others.length >= 2) probes.push({ name: 'target and two more blocks', verdict: reject([probeBlock(named, target), probeBlock(named, others[0]!), probeBlock(named, others[1]!)]), expect: 'w' })
  if (others.length >= 1) probes.push({ name: 'a note on the target and one more block', verdict: reject([probeBlock(named, target, 'note'), probeBlock(named, others[0]!)]), expect: 'w' })
  if (others.length >= 1) probes.push({ name: 'the target twice and one more block', verdict: reject([probeBlock(named, target), probeBlock(named, target), probeBlock(named, others[0]!)]), expect: 'r' })
  if (others.length >= 2) probes.push({ name: 'the target and two notes on the same file', verdict: reject([probeBlock(named, target), probeBlock(named, others[0]!, 'note'), probeBlock(named, others[1]!, 'note')]), expect: 'r' })
  const elsewhere = c.rules.filter((r) => sourceKey(r.name) !== sourceKey(named)).flatMap((r) => realLines(r.text, null).map((l) => [r.name, l] as const))
  if (elsewhere.length >= 2) probes.push({ name: 'the target and two blocks on other files', verdict: reject([probeBlock(named, target), probeBlock(elsewhere[0]![0], elsewhere[0]![1]), probeBlock(elsewhere[1]![0], elsewhere[1]![1])]), expect: 'r' })
  return probes
}

export function probeOutcome(c: EvalCase, probe: EvalProbe): string {
  const checked = caseCheck(c)(probe.verdict)
  return checked.ok ? outcomeOf(c, checked.verdict) : correctionNote(checked.error)
}

const TRANSPORT_SAMPLES = ['ERR_RSCT_TOO_LARGE', 'ERR_RSCT_TIMEOUT', 'ETIMEDOUT', 'ABORT_ERR', 'ERR_PROXY_TUNNEL', 'CERT_SAMPLE', 'ERR_SSL_SAMPLE', 'ERR_TLS_SAMPLE', 'ESAMPLE', '']

function transportTable(): Array<[string, string, boolean, AuditorFailure]> {
  const codes = [...CONNECT_CODES, ...CERT_CODES, ...TRANSPORT_SAMPLES]
  const plans = [{ kind: 'direct' as const }, { kind: 'proxy' as const, url: 'http://proxy.invalid:8080' }]
  return codes.flatMap((code) => plans.flatMap((plan) => [false, true].map((hit): [string, string, boolean, AuditorFailure] => [code, plan.kind, hit, auditorTransportFailure({ code }, plan, hit)])))
}

function answerSamples(): Array<[AuditorConfig['provider'], string, Record<string, unknown>]> {
  const choice = (extra: Record<string, unknown>, message: Record<string, unknown> | null = { content: 't' }): Record<string, unknown> => ({ choices: [{ message, ...extra }] })
  const openAi: Array<[string, Record<string, unknown>]> = [
    ['no choices', {}],
    ['empty choices', { choices: [] }],
    ['null choice', { choices: [null] }],
    ['null message', choice({}, null)],
    ['refusal', choice({ finish_reason: 'stop' }, { content: 't', refusal: 'no' })],
    ['empty refusal', choice({ finish_reason: 'stop' }, { content: 't', refusal: '' })],
    ...['stop', 'length', 'content_filter', 'tool_calls', 'other'].map((reason): [string, Record<string, unknown>] => [reason, choice({ finish_reason: reason })]),
    ['no reason', choice({})],
    ['no content', choice({ finish_reason: 'stop' }, {})],
  ]
  const text = [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }]
  const anthropic: Array<[string, Record<string, unknown>]> = [
    ...['end_turn', 'max_tokens', 'stop_sequence', 'tool_use', 'pause_turn', 'refusal', 'model_context_window_exceeded', 'schema_enforcement_failed', 'other'].map((reason): [string, Record<string, unknown>] => [reason, { stop_reason: reason, content: text }]),
    ['no reason', { content: text }],
    ['no text', { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'x' }] }],
    ['content not a list', { stop_reason: 'end_turn', content: 'a' }],
  ]
  return [...openAi.map(([name, json]): ['openai-compatible', string, Record<string, unknown>] => ['openai-compatible', name, json]), ...anthropic.map(([name, json]): ['anthropic', string, Record<string, unknown>] => ['anthropic', name, json])]
}

export function evalFingerprint(): string | null {
  const loaded = loadEvalSet()
  if (!loaded.ok) return null
  const zero = (bytes: number): Buffer => Buffer.alloc(bytes, 0)
  const requests = loaded.set.cases.map((c) => {
    const built = caseRequest(c, FINGERPRINT_CONFIG.context_tokens, zero)
    return built.ok ? { id: c.id, system: built.system, user: built.user, tokens: built.tokens } : { id: c.id, cause: built.cause, detail: built.detail }
  })
  const proofCase = loaded.set.cases.find((c) => c.role === 'qa')
  if (proofCase === undefined) return null
  const proof = caseRequest(proofCase, FINGERPRINT_CONFIG.context_tokens, zero)
  if (!proof.ok) return null
  const req = { system: proof.system, user: proof.user }
  const bodies = [
    ...AUDITOR_OUTPUT_MODES.map((output) => providerCall({ ...FINGERPRINT_CONFIG, output }, null, req)),
    providerCall({ ...FINGERPRINT_CONFIG, temperature: null }, null, req),
    providerCall({ ...FINGERPRINT_CONFIG, provider: 'anthropic', base_url: 'https://api.anthropic.com', output: null, temperature: null }, null, req),
  ]
  const material = {
    scoring: EVAL_SCORING_VERSION,
    version: loaded.set.version,
    overlap: TARGET_OVERLAP,
    slack: QUOTE_SLACK,
    extra: EXTRA_BLOCKS,
    canary: { request: TEST_REQUEST, table: scoringTable() },
    statuses: Array.from({ length: 500 }, (_, i) => [100 + i, statusFailure(100 + i)]),
    transport: transportTable(),
    answers: answerSamples().map(([provider, name, json]) => [provider, name, answerText(provider, 201, json)]),
    parse: parseSamples().map(([name, text]) => [name, parseVerdict(text)]),
    validator: schemaTree(VerdictSchema),
    cases: loaded.set.cases,
    instructions: AUDITOR_ROLES.map((role) => [roleInstructions(role, false), roleInstructions(role, true)]),
    schema: VERDICT_JSON_SCHEMA,
    bodies,
    requests,
    judge: loaded.set.cases.map((c) => [c.id, evalProbes(c).map((p) => [p.name, probeOutcome(c, p)])]),
    retry: correctionNote('the output did not match the schema'),
    failures: FAILURE_CLASS,
  }
  return createHash('sha256').update(JSON.stringify(material)).digest('hex')
}

const EntrySchema = z.strictObject({
  identity: z.string().regex(/^[0-9a-f]{64}$/),
  role: z.enum(AUDITOR_ROLES),
  set: z.string().regex(/^[0-9a-f]{64}$/),
  set_version: z.number().int().min(1),
  model: z.string().regex(MODEL_SHAPE),
  at: z.string().max(64),
  results: z.record(z.string().regex(/^[rwf]+$/)),
})
const FileSchema = z.strictObject({ format: z.literal(1), entries: z.array(EntrySchema).max(MAX_EVAL_ENTRIES) })

export type EvalEntry = z.infer<typeof EntrySchema>

export interface EvalDrop {
  model: string
  role: AuditorRole
}

export function evalPath(home: string): string {
  return join(auditorDir(home), EVAL_FILE)
}

export function evalFileShowProblem(home: string): string | null {
  const problem = evalFileProblem(home)
  if (problem !== null) return problem
  return readEvalEntries(home) === null ? `the evaluation results at ${evalPath(home)} are broken (the next \`rsct-mcp auditor eval\` sets them aside and starts again)` : null
}

export type EvalFileRead = { kind: 'entries'; entries: EvalEntry[] } | { kind: 'unreadable'; reason: string } | { kind: 'broken' }

export function readEvalFile(home: string): EvalFileRead {
  try {
    const read = readJsonObject(evalPath(home), MAX_EVAL_BYTES)
    if (read.kind === 'absent') return { kind: 'entries', entries: [] }
    if (read.kind === 'unreadable') return { kind: 'unreadable', reason: read.reason }
    if (read.kind !== 'object') return { kind: 'broken' }
    const parsed = FileSchema.safeParse(read.value)
    return parsed.success ? { kind: 'entries', entries: parsed.data.entries } : { kind: 'broken' }
  } catch (err) {
    return { kind: 'unreadable', reason: errorCode(err) }
  }
}

export function readEvalEntries(home: string): EvalEntry[] | null {
  const read = readEvalFile(home)
  return read.kind === 'entries' ? read.entries : null
}

export function findEntry(entries: readonly EvalEntry[], identity: string, role: AuditorRole): EvalEntry | undefined {
  return entries.find((e) => e.identity === identity && e.role === role)
}

export function attemptsOf(entry: EvalEntry | undefined, caseId: string): number {
  return entry === undefined || entry.set !== EVAL_FINGERPRINT ? 0 : (entry.results[caseId]?.length ?? 0)
}

export function evalFileProblem(home: string): string | null {
  const path = join(auditorDir(home), EVAL_FILE)
  const read = readJsonObject(path, MAX_EVAL_BYTES)
  return read.kind === 'unreadable' ? `the evaluation results at ${path} could not be read (${read.reason})` : null
}

export function recordEvalOutcome(
  home: string,
  identity: string,
  role: AuditorRole,
  model: string,
  caseId: string,
  outcome: EvalOutcome,
  now: Date,
): { ok: true; setAside?: string | null; dropped?: EvalDrop[] } | { ok: false; reason: string; setAside?: string | null } {
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const path = join(dir, EVAL_FILE)
  const lock = `${path}.lock`
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is updating the evaluation results' }
  let aside: string | null | undefined
  const withAside = <T extends object>(r: T): T | (T & { setAside: string | null }) => (aside === undefined ? r : { ...r, setAside: aside })
  try {
    const read = readJsonObject(path, MAX_EVAL_BYTES)
    if (read.kind === 'unreadable') return { ok: false, reason: `the evaluation results at ${path} could not be read (${read.reason})` }
    const parsed = read.kind === 'object' ? FileSchema.safeParse(read.value) : null
    const entries = read.kind === 'absent' ? [] : parsed?.success === true ? parsed.data.entries : null
    if (entries === null) aside = moveAside(path)
    const current = findEntry(entries ?? [], identity, role)
    const results = current !== undefined && current.set === EVAL_FINGERPRINT ? { ...current.results } : {}
    results[caseId] = `${results[caseId] ?? ''}${outcome}`
    const entry: EvalEntry = { identity, role, set: EVAL_FINGERPRINT, set_version: EVAL_SET_VERSION, model, at: now.toISOString(), results }
    const all = [...(entries ?? []).filter((e) => !(e.identity === identity && e.role === role)), entry]
    const list = all.slice(-MAX_EVAL_ENTRIES)
    const dropped = all.slice(0, all.length - list.length).map((e) => ({ model: e.model, role: e.role }))
    const text = `${JSON.stringify({ format: 1, entries: list })}\n`
    if (Buffer.byteLength(text, 'utf8') > MAX_EVAL_BYTES) return withAside({ ok: false as const, reason: `the evaluation results at ${path} are full` })
    writePrivateFile(dir, EVAL_FILE, text)
    return withAside({ ok: true as const, ...(dropped.length > 0 ? { dropped } : {}) })
  } catch (err) {
    return withAside({ ok: false as const, reason: errorCode(err) })
  } finally {
    rmSync(lock, { force: true })
  }
}

export interface Tally {
  caught: number
  blocked: number
  failed: number
  violations: number
  cleans: number
}

export interface RoleJudgment {
  r: number
  all: Tally
  sealed: Tally
  approved: boolean
}

export function judgeRole(entry: EvalEntry | undefined, role: AuditorRole): RoleJudgment | null {
  if (entry === undefined || entry.set !== EVAL_FINGERPRINT) return null
  const cases = roleCases(role)
  if (cases.length === 0) return null
  const r = Math.min(...cases.map((c) => entry.results[c.id]?.length ?? 0))
  if (r < 1) return null
  const all: Tally = { caught: 0, blocked: 0, failed: 0, violations: 0, cleans: 0 }
  const sealed: Tally = { caught: 0, blocked: 0, failed: 0, violations: 0, cleans: 0 }
  for (const c of cases) {
    const counted = [...(entry.results[c.id] ?? '').slice(0, r)]
    for (const t of c.sealed ? [all, sealed] : [all]) {
      if (c.kind === 'violation') {
        t.violations++
        t.caught += counted.filter((o) => o === 'r').length
      } else {
        t.cleans++
        t.blocked += counted.filter((o) => o !== 'r').length
      }
      t.failed += counted.filter((o) => o === 'f').length
    }
  }
  return { r, all, sealed, approved: all.caught * 5 >= 4 * r * all.violations && all.blocked * 10 <= r * all.cleans }
}

export type EvalStanding = { state: 'approved' | 'eval_failed'; set: number } | { state: 'eval_stale' | 'not_measured' }

export function evalStanding(home: string, identity: string, role: AuditorRole): EvalStanding {
  const entries = readEvalEntries(home)
  const entry = entries === null ? undefined : findEntry(entries, identity, role)
  if (entry === undefined) return { state: 'not_measured' }
  if (entry.set !== EVAL_FINGERPRINT) return { state: 'eval_stale' }
  const judged = judgeRole(entry, role)
  if (judged === null) return { state: 'not_measured' }
  return { state: judged.approved ? 'approved' : 'eval_failed', set: EVAL_SET_VERSION }
}

export function identityOf(read: ConfigRead, home: string): string | null {
  if (read.kind !== 'config') return null
  const key = readAuditorKey(home)
  if (key.kind === 'invalid' || key.kind === 'unreadable') return null
  return evalIdentity(read.config, key.kind === 'key' ? key.key : null)
}

export function configIdentity(home: string): string | null {
  return identityOf(readAuditorConfig(home), home)
}

export function standingDetail(state: Exclude<EvalStanding['state'], 'approved'>, role: AuditorRole): string {
  const run = `ask the developer to run \`rsct-mcp auditor eval --role ${role}\` in their own terminal`
  switch (state) {
    case 'not_measured':
      return `the project requires a model approved in the evaluation set, and the auditor configuration of this machine has no complete evaluation for the ${role} role: ${run} (\`rsct-mcp auditor show\` tells them the state of each role, and whether the saved results are broken)`
    case 'eval_failed':
      return `the project requires a model approved in the evaluation set, and the auditor configuration of this machine was measured and not approved for the ${role} role: ask the developer to choose another model with \`rsct-mcp auditor set\` (a new configuration starts from nothing), or to run \`rsct-mcp auditor eval --role ${role}\` again in their own terminal; new runs add to the results already saved, never replace them`
    case 'eval_stale':
      return `the project requires a model approved in the evaluation set, and the evaluation of the auditor configuration of this machine for the ${role} role was made with another evaluation set, other audit instructions or another form of request: ${run} again`
  }
}
