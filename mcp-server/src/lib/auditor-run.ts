import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { approvedAuditorConfig, auditorMachineState } from './auditor-approval.js'
import { changeManifest, planArtifactHash, readPlanArtifact, type ChangeEntry, type PlanPart } from './auditor-hash.js'
import { buildAuditPackage, buildSelfReviewPackage, expectedRoadmapItem, type PackageInput, type SelfReviewPackage } from './auditor-package.js'
import { effectiveTier, isolateFrozenPlan, planFolder, readFrozenPlan } from './auditor-plan.js'
import { effectiveAuditor, type AuditorTier, type EffectiveAuditor } from './auditor-project.js'
import { auditorFailureMessage, createAuditorProvider, requestVerdict, type AuditorRole, type AuditorVerdict } from './auditor-provider.js'
import { appendAuditorRecord, ensureAuditorStateDir, lastIndexOf, makeFolder, projectIdentity, type AuditorDeps, type AuditorRecord } from './auditor-records.js'
import { loadAuditorState, noteTampered } from './auditor-state.js'
import type { SourceDeps } from './auditor-sources.js'
import { addAuditorNotice, anchorRejection, auditorHome, takeDailyCall, type AnchoredRejection } from './auditor-store.js'
import { checkVerdict, previousBlocks, ruleIndex, type PreviousBlock } from './auditor-verdict.js'
import { openSweepRepo, readHeadFile, type SweepRepo } from './comment-sweep/git-reads.js'
import type { GovernanceGit } from './governance-source.js'
import type { NotionTransport } from './notion-api.js'
import type { NotionReadDeps } from './notion-read.js'
import type { DialogOptions, DialogResult } from './os-dialog.js'
import { readPhaseState } from './phase-scope.js'
import { memoryEnabled, parseRsctConfigText, type RsctConfig } from './project-root.js'
import { readRunAlone } from './run-alone.js'
import { compileExtraPatterns } from './secrets.js'

export interface AuditorRunDeps {
  home?: string
  now?: () => Date
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  transport?: NotionTransport
  env?: NodeJS.ProcessEnv
  nodeVersion?: string
  sleep?: (ms: number) => Promise<void>
  notion?: NotionReadDeps
  governanceGit?: GovernanceGit
  universeHome?: string
  random?: (bytes: number) => Buffer
}

const PHASE_ROLE: Readonly<Record<string, AuditorRole>> = { verification: 'pm', test: 'qa', review: 'reviewer' }
const SHOWN_FINDINGS_CHARS = 8_000
const DETAIL_SHOWN = 500
const EXCERPT_SHOWN = 300
export const MAX_REVIEW_CHARS = 20_000

export interface AcceptanceRange {
  source: string
  base: string | null
  baseLabel: string
  tip: string
  tree: string
  planHash: string
  commits: { plan: string[]; other: string[]; unlinked: string[] }
  subjects: ReadonlyMap<string, string>
}

export interface Target {
  role: AuditorRole
  specSlug: string | null
  tier: AuditorTier
  artifactHash: string
  plan: { plan: PlanPart | null; spec: PlanPart | null }
  planMissing: boolean
  change: ChangeEntry[] | null
  repo: SweepRepo
  records: AuditorRecord[]
  rejections: AnchoredRejection[]
  frozenAt: number
  auditor: EffectiveAuditor
  runAlone: boolean
  range: AcceptanceRange | null
}

export type Unavailable = { status: 'off' | 'no_role' | 'not_required' | 'unreadable' | 'plan_changed'; message: string }

export interface ShownFinding {
  severity: 'block' | 'note'
  title: string
  detail: string
  citation: { source: string; excerpt: string; ref: string } | null
}

export type RunOutcome =
  | Unavailable
  | { status: 'approved' | 'rejected'; role: AuditorRole; artifact_hash: string; level: 1; model: string; findings: ShownFinding[]; findings_left_out: number; previous_blocks: Array<{ title: string; resolved: boolean }> | null; report: string | null; message: string }
  | { status: 'already_audited'; role: AuditorRole; artifact_hash: string; decision: string; at: string; message: string }
  | { status: 'in_progress'; role: AuditorRole; artifact_hash: string; until: string; message: string }
  | { status: 'fallback'; role: AuditorRole; artifact_hash: string; level: 3; causes: Array<{ level: number; cause: string; detail: string }>; message: string }
  | { status: 'record_failed'; message: string }

export function recordDeps(deps: AuditorRunDeps): AuditorDeps {
  return { ...(deps.home !== undefined && { home: deps.home }), ...(deps.now !== undefined && { now: deps.now() }) }
}

function nowOf(deps: AuditorRunDeps): Date {
  return deps.now?.() ?? new Date()
}

export function resolveTarget(projectRoot: string, deps: AuditorRunDeps): { ok: true; t: Target } | ({ ok: false } & Unavailable) {
  const auditor = effectiveAuditor(projectRoot)
  if (!auditor.enabled) return { ok: false, status: 'off', message: 'The auditor is off in this project ("auditor": {"enabled": true} in .rsct.json turns it on). Nothing was read or sent.' }
  const state = readPhaseState(projectRoot).state
  const role = state?.phase !== undefined ? PHASE_ROLE[state.phase] : undefined
  const specSlug = state?.spec_slug
  if (state === null || role === undefined || specSlug === undefined) {
    return { ok: false, status: 'no_role', message: `No auditor role now${state?.phase !== undefined ? ` (phase ${state.phase})` : ''}: the roles run at the end of V (pm), T (qa) and REVIEW (reviewer) of a task.` }
  }
  const repo = openSweepRepo(projectRoot)
  if (repo === null) return { ok: false, status: 'unreadable', message: 'git could not open the repository, so RSCT cannot tell what to audit.' }
  const read = loadAuditorState(projectRoot, recordDeps(deps))
  if (read.unreadable !== null) return { ok: false, status: 'unreadable', message: `The auditor records could not be read (${read.unreadable}).` }
  const runAlone = readRunAlone(state)?.active === true
  if (role === 'pm') {
    const tier = effectiveTier(state.verification?.spec_tier)
    if (tier !== 'standard' && tier !== 'complex') return { ok: false, status: 'not_required', message: 'The pm role audits only the V of standard and complex tasks.' }
    if (!auditor.tiers.includes(tier)) return { ok: false, status: 'not_required', message: `The auditor does not cover ${tier} tasks in this project.` }
    const artifact = readPlanArtifact(projectRoot, state.verification?.plan_slug ?? null, specSlug)
    return {
      ok: true,
      t: { role, specSlug, tier, artifactHash: artifact?.hash ?? planArtifactHash(null, null), plan: { plan: artifact?.plan ?? null, spec: artifact?.spec ?? null }, planMissing: artifact === null, change: null, repo, records: read.records, rejections: read.rejections, frozenAt: -1, auditor, runAlone, range: null },
    }
  }
  const folder = planFolder(projectRoot)
  const frozenAt = lastIndexOf(read.records, (r) => r.type === 'plan_frozen' && r.spec_slug === specSlug && r.folder === folder)
  const frozen = frozenAt < 0 ? undefined : read.records[frozenAt]!
  const redo = 'Start the code phase again (rsct_phase_code_start freezes the plan); when it asks for the pm, run the V again first.'
  if (frozen === undefined) {
    return { ok: false, status: 'plan_changed', message: `No frozen plan for '${specSlug}' in the auditor records: the code phase started with the auditor off, or the records lost it. ${redo}` }
  }
  const tier = effectiveTier(typeof frozen.tier === 'string' ? frozen.tier : null)
  if (!auditor.tiers.includes(tier)) return { ok: false, status: 'not_required', message: `The auditor does not cover ${tier} tasks in this project.` }
  const planHash = typeof frozen.plan_hash === 'string' ? frozen.plan_hash : null
  let plan: { plan: PlanPart | null; spec: PlanPart | null } = { plan: null, spec: null }
  if (planHash !== null) {
    const copy = readFrozenPlan(projectRoot, planHash)
    if (copy.state === 'unreadable') {
      return { ok: false, status: 'unreadable', message: `The frozen copy of the plan of '${specSlug}' could not be read (${copy.reason}); nothing was set aside. Try again when it can be read.` }
    }
    if (copy.state === 'mismatch') {
      const aside = isolateFrozenPlan(projectRoot, planHash, recordDeps(deps))
      if (aside === null) {
        return { ok: false, status: 'unreadable', message: `The frozen copy of the plan of '${specSlug}' is not the text it was frozen with, and it could not be set aside. Try again when it can be moved.` }
      }
      appendAuditorRecord(projectRoot, 'tampered', specSlug, { what: 'frozen_plan', path: `plans/${planHash}.json`, isolated_to: aside }, recordDeps(deps))
      noteTampered(projectRoot, 'frozen_plan', specSlug, recordDeps(deps))
    }
    if (copy.state !== 'present') {
      return { ok: false, status: 'plan_changed', message: `The frozen copy of the plan of '${specSlug}' is ${copy.state === 'missing' ? 'gone' : 'not the text it was frozen with, and was set aside'}. ${redo}` }
    }
    plan = { plan: copy.plan, spec: copy.spec }
  }
  const planSlug = typeof frozen.plan_slug === 'string' ? frozen.plan_slug : null
  const live = readPlanArtifact(projectRoot, planSlug, specSlug)?.hash ?? null
  if (live !== planHash) {
    return {
      ok: false,
      status: 'plan_changed',
      message: `The plan of '${specSlug}' changed after the code phase started (frozen ${planHash === null ? 'with no plan file' : `sha256 ${planHash.slice(0, 12)}`}, now ${live === null ? 'no plan file' : `sha256 ${live.slice(0, 12)}`}). The auditor checks the work against the plan the V approved: put the plan back, or run the V again and start the code phase again.`,
    }
  }
  const manifest = changeManifest(projectRoot, planHash)
  if (!manifest.ok) return { ok: false, status: 'unreadable', message: `RSCT could not read the change to audit: ${manifest.reason}.` }
  return {
    ok: true,
    t: { role, specSlug, tier, artifactHash: manifest.hash, plan, planMissing: false, change: manifest.entries, repo, records: read.records, rejections: read.rejections, frozenAt, auditor, runAlone, range: null },
  }
}

export function sameSlug(recorded: unknown, t: Pick<Target, 'role' | 'specSlug'>): boolean {
  return t.role === 'acceptance' || recorded === t.specSlug
}

function sameTarget(r: AuditorRecord, t: Target): boolean {
  return sameSlug(r.spec_slug, t) && r.role === t.role && r.artifact_hash === t.artifactHash
}

function committedConfig(repo: SweepRepo): RsctConfig | null {
  const head = readHeadFile(repo, `${repo.prefix}.rsct.json`)
  if (head.state !== 'present') return null
  const parsed = parseRsctConfigText(head.text)
  return parsed.ok ? parsed.config : null
}

function packageInput(projectRoot: string, config: RsctConfig | null, t: Target, previous: PreviousBlock[], deps: AuditorRunDeps): PackageInput {
  const committed = committedConfig(t.repo)
  const sources: SourceDeps = {
    config: committed ?? config,
    ...(deps.governanceGit !== undefined && { governanceGit: deps.governanceGit }),
    ...(deps.notion !== undefined && { notion: deps.notion }),
    ...(deps.universeHome !== undefined && { universeHome: deps.universeHome }),
  }
  return {
    projectRoot,
    role: t.role,
    specSlug: t.specSlug,
    plan: t.plan,
    planMissing: t.planMissing,
    repo: t.repo,
    change: t.change,
    previous,
    extra: compileExtraPatterns([...(config?.secrets_extra_patterns ?? []), ...(committed?.secrets_extra_patterns ?? [])]).compiled,
    memory: memoryEnabled(config),
    sources,
    range: t.range,
    ...(deps.random !== undefined && { random: deps.random }),
  }
}

type LevelOne =
  | { ok: true; verdict: AuditorVerdict; body: Record<string, unknown>; model: string; masked: Array<{ source: string; lines: number[] }> }
  | { ok: false; cause: string; detail: string; model: string | null }

async function levelOne(projectRoot: string, config: RsctConfig | null, t: Target, previous: PreviousBlock[], deps: AuditorRunDeps): Promise<LevelOne | { ok: false; recordFailed: string }> {
  const home = deps.home ?? auditorHome()
  if (t.auditor.require_eval) return { ok: false, cause: 'not_measured', detail: 'the project requires a model approved in the evaluation set, and no evaluation exists yet', model: null }
  if (t.runAlone) {
    const machine = auditorMachineState(home)
    if (machine.state !== 'approved') return { ok: false, cause: machine.state, detail: 'run alone never opens the approval window, and the auditor configuration of this machine is not approved', model: null }
  }
  const approved = await approvedAuditorConfig({ home, now: nowOf(deps), ...(deps.promptFn !== undefined && { promptFn: deps.promptFn }) })
  if (!approved.ok) return { ok: false, cause: approved.failure === 'declined' || approved.failure === 'no_channel' ? 'not_approved' : approved.failure, detail: approved.detail, model: null }
  const model = approved.config.model
  if (t.auditor.local_only && !approved.target.local) return { ok: false, cause: 'local_only', detail: 'the project allows only a local auditor and the one on this machine is remote', model }
  const input = packageInput(projectRoot, config, t, previous, deps)
  const built = await buildAuditPackage(input, approved.config.context_tokens)
  if (!built.ok) return { ok: false, cause: built.cause, detail: built.detail, model }
  const until = new Date(nowOf(deps).getTime() + (2 * approved.config.timeout_s + 30) * 1000).toISOString()
  const started = appendAuditorRecord(projectRoot, 'run_started', t.specSlug, { role: t.role, artifact_hash: t.artifactHash, until }, recordDeps(deps))
  if (!started.ok) return { ok: false, recordFailed: started.reason }
  const provider = createAuditorProvider(approved.config, approved.target, approved.key, {
    ...(deps.transport !== undefined && { transport: deps.transport }),
    ...(deps.env !== undefined && { env: deps.env }),
    ...(deps.nodeVersion !== undefined && { nodeVersion: deps.nodeVersion }),
    ...(deps.sleep !== undefined && { sleep: deps.sleep }),
  })
  const check = checkVerdict({ role: t.role, rules: ruleIndex(built.pkg.rules), roadmapItem: t.role === 'pm' || t.role === 'acceptance' ? expectedRoadmapItem(t.plan) : null, previous })
  const result = await requestVerdict(provider, { system: built.pkg.system, user: built.pkg.user }, () => takeDailyCall(approved.config.daily_limit, home, nowOf(deps)), check)
  if (!result.ok) return { ok: false, cause: result.failure, detail: auditorFailureMessage(result.failure), model }
  const body = {
    role: t.role,
    level: 1,
    mode: 'provider',
    provider: approved.config.provider,
    model,
    host: approved.target.host,
    config_hash: approved.hash,
    sampling: result.sampling,
    tier: t.tier,
    artifact_hash: t.artifactHash,
    sources: built.pkg.sources,
    eval: 'not_measured',
    decision: result.verdict.decision,
    findings: result.verdict.findings,
    previous_blocks: previous.length === 0 ? null : previous.map((p) => ({ title: p.title, resolved: result.verdict.previous_blocks.find((b) => b.id === p.id)?.resolved === true })),
    manifest: t.change === null || t.range !== null ? null : writeManifest(projectRoot, t.change),
    ...(t.range !== null && { plan_hash: t.range.planHash, tree: t.range.tree }),
  }
  return { ok: true, verdict: result.verdict, body, model, masked: built.pkg.masked }
}

function writeManifest(projectRoot: string, entries: readonly ChangeEntry[]): string | null {
  const text = entries.map((e) => `${e.status}\0${e.path}\0${e.blob}`).join('\0')
  const hash = createHash('sha256').update(text, 'utf8').digest('hex')
  try {
    const dir = join(ensureAuditorStateDir(projectRoot), 'manifests')
    makeFolder(dir)
    writeFileSync(join(dir, hash), text, 'utf8')
    return hash
  } catch {
    return null
  }
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-')
}

function writeReport(projectRoot: string, name: string, text: string): string | null {
  const rel = join('.rsct', 'reports', name)
  try {
    mkdirSync(join(projectRoot, '.rsct', 'reports'), { recursive: true })
    writeFileSync(join(projectRoot, rel), text, 'utf8')
    return rel.replace(/\\/g, '/')
  } catch {
    return null
  }
}

function findingLines(findings: readonly ShownFinding[]): string[] {
  return findings.flatMap((f) => [
    `### ${f.severity === 'block' ? 'BLOCK' : 'note'}: ${f.title}`,
    '',
    f.detail,
    ...(f.citation !== null ? ['', `Cited: ${f.citation.source}${f.citation.ref.length > 0 ? ` (${f.citation.ref})` : ''}`, '', `> ${f.citation.excerpt.replace(/\n/g, '\n> ')}`] : []),
    '',
  ])
}

function verdictReport(t: Target, body: Record<string, unknown>, verdict: AuditorVerdict, masked: ReadonlyArray<{ source: string; lines: number[] }>): string {
  return [
    `# RSCT auditor — ${t.role}`,
    '',
    `- Task: ${t.specSlug ?? 'not known on this machine'}`,
    ...(t.range !== null ? [`- Plan (sha256): ${t.range.planHash}`, `- Integrated: ${t.range.source} at ${t.range.tip} (tree ${t.range.tree}), from ${t.range.base ?? 'the whole tree'}`] : []),
    `- Change audited (sha256): ${t.artifactHash}`,
    `- Auditor: ${String(body.provider)} / ${String(body.model)} (level 1)`,
    `- Decision: ${verdict.decision}`,
    ...(masked.length > 0 ? [`- Masked before sending: ${masked.map((m) => `${m.source} line(s) ${m.lines.join(', ')}`).join('; ')}`] : []),
    '',
    '## Findings',
    '',
    ...(verdict.findings.length === 0 ? ['None.', ''] : findingLines(verdict.findings)),
  ].join('\n')
}

function shown(findings: readonly ShownFinding[]): { list: ShownFinding[]; leftOut: number } {
  const ordered = [...findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'block' ? -1 : 1))
  const list: ShownFinding[] = []
  let room = SHOWN_FINDINGS_CHARS
  for (const f of ordered) {
    const cutDown: ShownFinding = {
      ...f,
      detail: f.detail.length > DETAIL_SHOWN ? `${f.detail.slice(0, DETAIL_SHOWN)}…` : f.detail,
      citation: f.citation === null ? null : { ...f.citation, excerpt: f.citation.excerpt.length > EXCERPT_SHOWN ? `${f.citation.excerpt.slice(0, EXCERPT_SHOWN)}…` : f.citation.excerpt },
    }
    const cost = JSON.stringify(cutDown).length
    if (cost > room) break
    room -= cost
    list.push(cutDown)
  }
  return { list, leftOut: findings.length - list.length }
}

export type ResolvedTarget = { ok: true; t: Target } | ({ ok: false } & Unavailable)

function releaseHint(t: Target): string {
  return t.role === 'acceptance'
    ? 'Only the developer can override it, in the dialog of the merge, rebase or push (dev_approval.override_auditor_acceptance).'
    : 'Only the developer can release a rejection (rsct_auditor_release).'
}

function fixHint(t: Target): string {
  return t.role === 'acceptance'
    ? 'fix each block in new commits (the acceptance is keyed by the tree), then call rsct_auditor_run with role "acceptance" again'
    : 'fix each block, then call rsct_auditor_run again'
}

export async function runAuditor(projectRoot: string, config: RsctConfig | null, deps: AuditorRunDeps = {}, resolved: ResolvedTarget = resolveTarget(projectRoot, deps)): Promise<RunOutcome> {
  if (!resolved.ok) return { status: resolved.status, message: resolved.message }
  const t = resolved.t
  const anchored = t.rejections.find((a) => sameSlug(a.spec_slug, t) && a.role === t.role && a.artifact_hash === t.artifactHash)
  if (anchored !== undefined) {
    return { status: 'already_audited', role: t.role, artifact_hash: t.artifactHash, decision: 'reject', at: String(anchored.at), message: `This change was already rejected for the ${t.role} role. A valid verdict is final for the same change: ${fixHint(t)}. ${releaseHint(t)}` }
  }
  const mine = t.records.map((r, i) => ({ r, i })).filter(({ r }) => sameTarget(r, t))
  const done = mine.filter(({ r }) => r.type === 'verdict').at(-1)
  if (done !== undefined) {
    return { status: 'already_audited', role: t.role, artifact_hash: t.artifactHash, decision: String(done.r.decision), at: done.r.at, message: `This change was already audited for the ${t.role} role (${String(done.r.decision)}). A valid verdict is final for the same change: change the work to audit it again.` }
  }
  const started = mine.filter(({ r }) => r.type === 'run_started').at(-1)
  if (started !== undefined && typeof started.r.until === 'string' && Date.parse(started.r.until) > nowOf(deps).getTime() && !mine.some(({ r, i }) => i > started.i && r.type === 'fallback')) {
    return { status: 'in_progress', role: t.role, artifact_hash: t.artifactHash, until: started.r.until, message: `An audit of this change for the ${t.role} role is already running (until ${started.r.until} at the latest). Wait for it instead of calling again.` }
  }
  const previous = previousBlocks(t.records, t.role, t.specSlug, t.range?.planHash ?? null)
  const one = await levelOne(projectRoot, config, t, previous, deps)
  if ('recordFailed' in one) return { status: 'record_failed', message: `The auditor records could not be written (${one.recordFailed}), so nothing was sent.` }
  if (one.ok) {
    const recorded = appendAuditorRecord(projectRoot, 'verdict', t.specSlug, one.body, recordDeps(deps))
    if (!recorded.ok) return { status: 'record_failed', message: `The verdict came back but could not be recorded (${recorded.reason}). Call rsct_auditor_run again.` }
    const kept = one.verdict.decision === 'reject' ? anchorRejection(projectIdentity(projectRoot), recorded.record, deps.home ?? auditorHome()) : { ok: true as const }
    const report = writeReport(projectRoot, `auditor-${stamp(nowOf(deps))}-${t.role}.md`, verdictReport(t, one.body, one.verdict, one.masked))
    const { list, leftOut } = shown(one.verdict.findings)
    const rejected = one.verdict.decision === 'reject'
    return {
      status: rejected ? 'rejected' : 'approved',
      role: t.role,
      artifact_hash: t.artifactHash,
      level: 1,
      model: one.model,
      findings: list,
      findings_left_out: leftOut,
      previous_blocks: one.body.previous_blocks as Array<{ title: string; resolved: boolean }> | null,
      report,
      message: rejected
        ? `The auditor (${one.model}) rejected this ${t.role} step: ${fixHint(t)}; the next audit checks whether each block was resolved. ${releaseHint(t)}${kept.ok ? '' : ` ⚠ The rejection could not be kept in the key folder (${kept.reason}): tell the developer, since deleting the auditor records would now allow a new audit of this change.`}`
        : `The auditor (${one.model}) approved this ${t.role} step.`,
    }
  }
  const causes = [
    { level: 1, cause: one.cause, detail: one.detail },
    { level: 2, cause: 'level2_unavailable', detail: 'the subagent mode is not available in this version' },
  ]
  for (const [i, c] of causes.entries()) {
    const fell = appendAuditorRecord(projectRoot, 'fallback', t.specSlug, { role: t.role, artifact_hash: t.artifactHash, from_level: i + 1, to_level: i + 2, cause: c.cause }, recordDeps(deps))
    if (!fell.ok) return { status: 'record_failed', message: `The fall to the next level could not be recorded (${fell.reason}). Call rsct_auditor_run again.` }
  }
  const noticed = addAuditorNotice(projectIdentity(projectRoot), { at: nowOf(deps).toISOString(), spec_slug: t.specSlug ?? '', role: t.role, artifact_hash: t.artifactHash, cause: one.cause, model: one.model, level: 3 }, deps.home ?? auditorHome())
  const told = noticed.ok ? 'This is recorded and the developer will see it.' : `This is recorded, but the notice for the developer could not be written (${noticed.reason}): tell the developer yourself.`
  return {
    status: 'fallback',
    role: t.role,
    artifact_hash: t.artifactHash,
    level: 3,
    causes,
    message: `The auditor could not do the ${t.role} role (${one.cause}: ${one.detail}). ${told} Do the role yourself now: call rsct_auditor_self_review${t.range !== null ? ` with role "acceptance" and source "${t.range.source}"` : ''} to get the role instructions and the project context, review, then call it again with your review.`,
  }
}

export type SelfReviewOutcome =
  | Unavailable
  | { status: 'already_audited'; message: string }
  | { status: 'not_yet'; message: string }
  | ({ status: 'package'; role: AuditorRole; artifact_hash: string; diff_file: string | null; how_to_submit: string } & Omit<SelfReviewPackage, 'diff'>)
  | { status: 'recorded'; role: AuditorRole; artifact_hash: string; report: string | null; message: string }
  | { status: 'record_failed'; message: string }

function writeDiffFile(projectRoot: string, t: Target, diff: string): string | null {
  try {
    const dir = join(ensureAuditorStateDir(projectRoot), 'self-review')
    makeFolder(dir)
    const path = join(dir, `${t.role}-${t.artifactHash}.diff`)
    writeFileSync(path, diff, 'utf8')
    return path
  } catch {
    return null
  }
}

export async function selfReview(projectRoot: string, config: RsctConfig | null, review: string | undefined, deps: AuditorRunDeps = {}, resolved: ResolvedTarget = resolveTarget(projectRoot, deps)): Promise<SelfReviewOutcome> {
  if (!resolved.ok) return { status: resolved.status, message: resolved.message }
  const t = resolved.t
  const mine = t.records.filter((r) => sameTarget(r, t))
  if (mine.some((r) => r.type === 'verdict')) return { status: 'already_audited', message: `This change already has a verdict for the ${t.role} role: rsct_auditor_run shows it.` }
  const fell = (from: number): boolean => mine.some((r) => r.type === 'fallback' && r.from_level === from)
  if (!fell(1) || !fell(2)) {
    return { status: 'not_yet', message: `Call rsct_auditor_run${t.range !== null ? ` with role "acceptance" and source "${t.range.source}"` : ''} first. Your own review is the last resort, taken only after the auditor and the subagent both failed for this exact change${mine.some((r) => r.type === 'fallback') ? '' : ' (the change may have moved since the last run)'}.` }
  }
  const previous = previousBlocks(t.records, t.role, t.specSlug, t.range?.planHash ?? null)
  if (review === undefined) {
    const pkg = await buildSelfReviewPackage(packageInput(projectRoot, config, t, previous, deps))
    const { diff, ...rest } = pkg
    return {
      status: 'package',
      role: t.role,
      artifact_hash: t.artifactHash,
      diff_file: writeDiffFile(projectRoot, t, diff),
      how_to_submit: 'Review the change in diff_file against the instructions and the selection (read the files in left_out when they matter), then call rsct_auditor_self_review again with review set to your review. It is recorded as your own review, without guarantee: it never counts as a verdict. Do not change the work in between, or the review no longer matches the change.',
      ...rest,
    }
  }
  const text = review.trim()
  const report = writeReport(
    projectRoot,
    `auditor-${stamp(nowOf(deps))}-${t.role}-self.md`,
    [`# RSCT auditor — ${t.role}, reviewed by the agent itself`, '', `- Task: ${t.specSlug ?? 'not known on this machine'}`, `- Change reviewed (sha256): ${t.artifactHash}`, '- Without guarantee: the auditor and the subagent both failed for this change.', '', '## Review', '', text, ''].join('\n'),
  )
  const recorded = appendAuditorRecord(
    projectRoot,
    'self_review',
    t.specSlug,
    { role: t.role, artifact_hash: t.artifactHash, text_sha256: createHash('sha256').update(text, 'utf8').digest('hex'), report, ...(t.range !== null && { plan_hash: t.range.planHash }) },
    recordDeps(deps),
  )
  if (!recorded.ok) return { status: 'record_failed', message: `Your review could not be recorded (${recorded.reason}).` }
  return { status: 'recorded', role: t.role, artifact_hash: t.artifactHash, report, message: `Your review of the ${t.role} role was recorded as the agent's own review, without guarantee. The developer sees that the auditor was not used for this change.` }
}
