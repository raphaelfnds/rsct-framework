import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { approvedAuditorConfig, auditorMachineState, subagentContextTokens } from './auditor-approval.js'
import { changeManifest, planArtifactHash, readPlanArtifact, type ChangeEntry, type PlanPart } from './auditor-hash.js'
import { buildAuditPackage, buildSelfReviewPackage, checkedRoadmapItem, roleCheck, type PackageInput, type SelfReviewPackage } from './auditor-package.js'
import { effectiveTier, isolateFrozenPlan, planFolder, readFrozenPlan } from './auditor-plan.js'
import { evalIdentity, evalStanding, identityOf, standingDetail } from './auditor-eval.js'
import { effectiveAuditor, type AuditorTier, type EffectiveAuditor } from './auditor-project.js'
import { auditorFailureMessage, createAuditorProvider, requestVerdict, VERDICT_JSON_SCHEMA, type AuditorRole, type AuditorVerdict } from './auditor-provider.js'
import { appendAuditorRecord, ensureAuditorStateDir, fellFrom, lastIndexOf, makeFolder, placeReason, projectIdentity, type AuditorDeps, type AuditorRecord } from './auditor-records.js'
import { loadAuditorState, noteTampered } from './auditor-state.js'
import type { SourceDeps } from './auditor-sources.js'
import { addAuditorNotice, anchorRejection, auditorHome, ensureMachineSecret, readAuditorConfig, takeDailyCall, type AnchoredRejection } from './auditor-store.js'
import {
  AGENT_DESCRIPTION,
  checkAuditorDefinition,
  codeState,
  compareVersions,
  MIN_CLIENT_VERSION,
  newCode,
  readPending,
  removePending,
  runCallWith,
  sha256,
  splitPages,
  startedRecord,
  SUBAGENT_HANDOUT_MARGIN_MS,
  SUBAGENT_HEADROOM_TOKENS,
  sweepPending,
  SUBAGENT_TTL_MS,
  tooLateToStart,
  writePending,
  type PendingPackage,
} from './auditor-subagent.js'
import { getClientInfo } from './client-info.js'
import { previousBlocks, type PreviousBlock } from './auditor-verdict.js'
import { openSweepRepo, readHeadFile, type SweepRepo } from './comment-sweep/git-reads.js'
import type { GovernanceGit } from './governance-source.js'
import type { NotionTransport } from './notion-api.js'
import type { NotionReadDeps } from './notion-read.js'
import type { DialogOptions, DialogResult } from './os-dialog.js'
import { readPhaseState } from './phase-scope.js'
import { memoryEnabled, parseRsctConfigText, type RsctConfig } from './project-root.js'
import { readRunAlone } from './run-alone.js'
import { compileExtraPatterns, someLineLooksSecret } from './secrets.js'
import { auditorHooksState } from './version-drift.js'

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
  claudeHome?: string
  clientVersion?: () => string | null
}

export interface RunRequest {
  subagentFailed?: string
  reread?: string
  levelOneFell?: { cause: string; detail: string; model: string | null }
}

export const SUBAGENT_FAILED_MAX = 300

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
  | { status: 'approved' | 'rejected'; role: AuditorRole; artifact_hash: string; level: 1 | 2; model: string; findings: ShownFinding[]; findings_left_out: number; previous_blocks: Array<{ title: string; resolved: boolean }> | null; report: string | null; message: string }
  | { status: 'subagent'; role: AuditorRole; artifact_hash: string; code: string; until: string; message: string }
  | { status: 'no_subagent'; message: string }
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
  if (folder === null) return { ok: false, status: 'unreadable', message: `The auditor records could not be read (${placeReason(projectRoot)}).` }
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
  if (t.auditor.local_only || t.auditor.require_eval) {
    const read = readAuditorConfig(home)
    if (t.auditor.local_only && read.kind === 'config' && !read.target.local) return { ok: false, cause: 'local_only', detail: 'the project allows only a local auditor and the one on this machine is remote', model: read.config.model }
    if (t.auditor.require_eval) {
      const identity = identityOf(read, home)
      const early = identity === null ? null : evalStanding(home, identity, t.role)
      if (early !== null && early.state !== 'approved') return { ok: false, cause: early.state, detail: standingDetail(early.state, t.role), model: null }
    }
  }
  if (t.runAlone) {
    const machine = auditorMachineState(home)
    if (machine.state !== 'approved') return { ok: false, cause: machine.state, detail: 'run alone never opens the approval window, and the auditor configuration of this machine is not approved', model: null }
  }
  const approved = await approvedAuditorConfig({ home, now: nowOf(deps), ...(deps.promptFn !== undefined && { promptFn: deps.promptFn }) })
  if (!approved.ok) return { ok: false, cause: approved.failure === 'declined' || approved.failure === 'no_channel' ? 'not_approved' : approved.failure, detail: approved.detail, model: null }
  const model = approved.config.model
  if (t.auditor.local_only && !approved.target.local) return { ok: false, cause: 'local_only', detail: 'the project allows only a local auditor and the one on this machine is remote', model }
  const evaluation = evalStanding(home, evalIdentity(approved.config, approved.key), t.role)
  if (t.auditor.require_eval && evaluation.state !== 'approved') return { ok: false, cause: evaluation.state, detail: standingDetail(evaluation.state, t.role), model }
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
  const check = roleCheck(t.role, built.pkg.rules, t.plan, previous)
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
    eval: evaluation.state === 'approved' || evaluation.state === 'eval_failed' ? { set: evaluation.set, approved: evaluation.state === 'approved' } : 'not_measured',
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

export function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-')
}

export function writeReport(projectRoot: string, name: string, text: string): string | null {
  const rel = join('.rsct', 'reports', name)
  try {
    mkdirSync(join(projectRoot, '.rsct', 'reports'), { recursive: true })
    writeFileSync(join(projectRoot, rel), text, 'utf8')
    return rel.replace(/\\/g, '/')
  } catch {
    return null
  }
}

export function removeReport(projectRoot: string, rel: string | null): void {
  if (rel === null) return
  try {
    rmSync(join(projectRoot, rel), { force: true })
  } catch {
    return
  }
}

export function findingLines(findings: readonly ShownFinding[]): string[] {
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

function verdictHowTo(role: AuditorRole): string {
  return [
    `When you have read every page, call rsct_auditor_verdict with the same code and verdict set to one JSON object of this schema, with role "${role}":`,
    JSON.stringify(VERDICT_JSON_SCHEMA),
  ].join('\n')
}

function runCall(t: Target, failed = false): string {
  return runCallWith([...(t.range !== null ? ['role "acceptance"', `source "${t.range.source}"`] : []), ...(failed ? ['subagent_failed set to the reason'] : [])])
}

function subagentOutcome(t: Target, code: string, until: string): RunOutcome {
  return {
    status: 'subagent',
    role: t.role,
    artifact_hash: t.artifactHash,
    code,
    until,
    message: `RSCT built the package for the ${t.role} role. Start the auditor subagent now: call the Agent tool with subagent_type "rsct-auditor", description "${AGENT_DESCRIPTION}" and prompt set to exactly ${code}, with nothing else in the prompt and no other parameter but run_in_background. Do not send it anything else and do not message it while it works. When it finishes, call ${runCall(t)} again: it returns the verdict. If the subagent cannot run, call ${runCall(t, true)}, and do the role yourself as that answer says. The code expires at ${until}.`,
  }
}

function startedOutcome(t: Target, until: string): RunOutcome {
  return {
    status: 'in_progress',
    role: t.role,
    artifact_hash: t.artifactHash,
    until,
    message: `The auditor subagent already started with this code for the ${t.role} role (it has until ${until}). Do not start it again and do not message it: wait for it to finish, then call ${runCall(t)} again for the verdict. If it stopped without a verdict, call ${runCall(t, true)}.`,
  }
}

function levelTwoOutcome(projectRoot: string, t: Target, r: AuditorRecord, deps: AuditorRunDeps): RunOutcome {
  const findings = (Array.isArray(r.findings) ? r.findings : []) as ShownFinding[]
  const { list, leftOut } = shown(findings)
  const rejected = r.decision === 'reject'
  const kept = rejected && !t.rejections.some((a) => a.sig === r.sig) ? anchorRejection(projectIdentity(projectRoot), r, deps.home ?? auditorHome()) : { ok: true as const }
  return {
    status: rejected ? 'rejected' : 'approved',
    role: t.role,
    artifact_hash: t.artifactHash,
    level: 2,
    model: 'subagent',
    findings: list,
    findings_left_out: leftOut,
    previous_blocks: Array.isArray(r.previous_blocks) ? (r.previous_blocks as Array<{ title: string; resolved: boolean }>) : null,
    report: typeof r.report === 'string' ? r.report : null,
    message: rejected
      ? `The auditor subagent rejected this ${t.role} step: ${fixHint(t)}; the next audit checks whether each block was resolved. ${releaseHint(t)}${kept.ok ? '' : ` ⚠ The rejection could not be kept in the key folder (${kept.reason}): tell the developer, since deleting the auditor records would now allow a new audit of this change.`}`
      : `The auditor subagent approved this ${t.role} step.`,
  }
}

function closeCode(projectRoot: string, t: Target, codeSha256: string, cause: string, extra: Record<string, unknown>, deps: AuditorRunDeps): { ok: true } | { ok: false; reason: string } {
  const fell = appendAuditorRecord(projectRoot, 'fallback', t.specSlug, { role: t.role, artifact_hash: t.artifactHash, from_level: 2, to_level: 3, cause, code_sha256: codeSha256, ...extra }, recordDeps(deps))
  if (!fell.ok) return fell
  removePending(projectRoot, codeSha256)
  return { ok: true }
}

const SPENT_DETAIL = 'the auditor subagent already read the package of this change and stopped without a verdict, so it is not started again for the same change'

type LevelTwo = { ok: true; code: string; until: string } | { ok: false; cause: string; detail: string } | { ok: false; recordFailed: string } | { ok: false; running: Pick<Target, 'records' | 'rejections'> }

function levelTwoHeld(projectRoot: string, t: Target, deps: AuditorRunDeps): LevelTwo | null {
  const fresh = loadAuditorState(projectRoot, recordDeps(deps))
  const now = nowOf(deps)
  if (fresh.unreadable === null && fresh.records.some((r) => r.type === 'subagent_pending' && sameTarget(r, t) && typeof r.code_sha256 === 'string' && codeState(fresh.records, r.code_sha256, now).state === 'open')) {
    return { ok: false, running: { records: fresh.records, rejections: fresh.rejections } }
  }
  if ([...t.records, ...(fresh.unreadable === null ? fresh.records : [])].some((r) => r.type === 'subagent_page' && sameTarget(r, t))) return { ok: false, cause: 'subagent_stopped_after_package', detail: SPENT_DETAIL }
  return null
}

async function levelTwo(projectRoot: string, config: RsctConfig | null, t: Target, previous: PreviousBlock[], deps: AuditorRunDeps): Promise<LevelTwo> {
  const before = levelTwoHeld(projectRoot, t, deps)
  if (before !== null) return before
  const version = deps.clientVersion !== undefined ? deps.clientVersion() : (getClientInfo()?.version ?? null)
  if (version === null || compareVersions(version, MIN_CLIENT_VERSION) < 0) {
    return { ok: false, cause: 'client_version', detail: version === null ? 'the Claude Code version is not known, and the subagent mode needs Claude Code ' + MIN_CLIENT_VERSION + ' or later' : `Claude Code ${version} is older than ${MIN_CLIENT_VERSION}, the first version that keeps the project instructions away from the subagent` }
  }
  const claudeHome = deps.claudeHome ?? homedir()
  const hooks = auditorHooksState(projectRoot, claudeHome)
  if (!hooks.ok) return { ok: false, cause: 'hooks_missing', detail: hooks.detail }
  const definition = checkAuditorDefinition(projectRoot, claudeHome)
  if (!definition.ok) return { ok: false, cause: 'definition_changed', detail: definition.detail }
  const home = deps.home ?? auditorHome()
  const now = nowOf(deps)
  const secret = ensureMachineSecret(home, now)
  if (!secret.ok) return { ok: false, cause: 'no_secret', detail: `the machine secret the hooks sign with is not available (${secret.reason})` }
  const context = await subagentContextTokens({ home, now, canPrompt: !t.runAlone, ...(deps.promptFn !== undefined && { promptFn: deps.promptFn }) })
  const built = await buildAuditPackage(packageInput(projectRoot, config, t, previous, deps), context.tokens, { reserved: SUBAGENT_HEADROOM_TOKENS, larger: 'the developer sets a larger context for the subagent with `rsct-mcp auditor subagent --context`' })
  if (!built.ok) return { ok: false, cause: built.cause, detail: built.detail }
  const held = levelTwoHeld(projectRoot, t, deps)
  if (held !== null) return held
  const code = newCode(deps.random)
  const until = new Date(nowOf(deps).getTime() + SUBAGENT_TTL_MS).toISOString()
  const pending: PendingPackage = {
    format: 1,
    code,
    role: t.role,
    artifact_hash: t.artifactHash,
    spec_slug: t.specSlug,
    pages: splitPages([built.pkg.system, verdictHowTo(t.role), built.pkg.user].join('\n\n')),
    rules: built.pkg.rules,
    roadmap_item: checkedRoadmapItem(t.role, t.plan),
    previous,
    verdict_body: {
      role: t.role,
      level: 2,
      mode: 'subagent',
      provider: 'subagent',
      model: null,
      host: null,
      config_hash: null,
      sampling: null,
      tier: t.tier,
      artifact_hash: t.artifactHash,
      sources: built.pkg.sources,
      eval: 'not_measured',
      manifest: t.change === null || t.range !== null ? null : writeManifest(projectRoot, t.change),
      ...(t.range !== null && { plan_hash: t.range.planHash, tree: t.range.tree }),
    },
    report: {
      task: t.specSlug ?? 'not known on this machine',
      plan_hash: t.range?.planHash ?? null,
      range: t.range === null ? null : `${t.range.source} at ${t.range.tip} (tree ${t.range.tree}), from ${t.range.base ?? 'the whole tree'}`,
      masked: built.pkg.masked,
    },
    until,
  }
  const written = writePending(projectRoot, pending)
  if (!written.ok) return { ok: false, cause: 'pending_unwritable', detail: `the package could not be kept for the subagent (${written.reason})` }
  const codeSha256 = sha256(code)
  const recorded = appendAuditorRecord(
    projectRoot,
    'subagent_pending',
    t.specSlug,
    { role: t.role, artifact_hash: t.artifactHash, code_sha256: codeSha256, package_sha256: written.sha, definition_sha256: definition.sha256, pages: pending.pages.length, until },
    recordDeps(deps),
  )
  if (!recorded.ok) {
    removePending(projectRoot, codeSha256)
    return { ok: false, recordFailed: recorded.reason }
  }
  return { ok: true, code, until }
}

function fallToSelf(projectRoot: string, t: Target, causes: Array<{ level: number; cause: string; detail: string }>, model: string | null, deps: AuditorRunDeps, declaredByAgent = false): RunOutcome {
  const last = causes.at(-1)!
  const noticed = addAuditorNotice(projectIdentity(projectRoot), { at: nowOf(deps).toISOString(), spec_slug: t.specSlug ?? '', role: t.role, artifact_hash: t.artifactHash, cause: causes.map((c) => c.cause).join(' → '), model, level: 3, ...(declaredByAgent ? { declared_by: 'agent' as const } : {}) }, deps.home ?? auditorHome())
  const told = noticed.ok ? 'This is recorded and the developer will see it.' : `This is recorded, but the notice for the developer could not be written (${noticed.reason}): tell the developer yourself.`
  return {
    status: 'fallback',
    role: t.role,
    artifact_hash: t.artifactHash,
    level: 3,
    causes,
    message: `Neither the auditor nor the auditor subagent can do the ${t.role} role (${last.cause}: ${last.detail}). ${told} Do the role yourself now: call rsct_auditor_self_review${t.range !== null ? ` with role "acceptance" and source "${t.range.source}"` : ''} to get the role instructions and the project context, review, then call it again with your review.`,
  }
}

export async function runAuditor(projectRoot: string, config: RsctConfig | null, deps: AuditorRunDeps = {}, resolved: ResolvedTarget = resolveTarget(projectRoot, deps), request: RunRequest = {}): Promise<RunOutcome> {
  if (!resolved.ok) return { status: resolved.status, message: resolved.message }
  const t = resolved.t
  sweepPending(projectRoot, t.records, nowOf(deps))
  const mine = t.records.map((r, i) => ({ r, i })).filter(({ r }) => sameTarget(r, t))
  const done = mine.filter(({ r }) => r.type === 'verdict').at(-1)
  if (done !== undefined && done.r.level === 2) return levelTwoOutcome(projectRoot, t, done.r, deps)
  const anchored = t.rejections.find((a) => sameSlug(a.spec_slug, t) && a.role === t.role && a.artifact_hash === t.artifactHash)
  if (anchored !== undefined) {
    return { status: 'already_audited', role: t.role, artifact_hash: t.artifactHash, decision: 'reject', at: String(anchored.at), message: `This change was already rejected for the ${t.role} role. A valid verdict is final for the same change: ${fixHint(t)}. ${releaseHint(t)}` }
  }
  if (done !== undefined) {
    return { status: 'already_audited', role: t.role, artifact_hash: t.artifactHash, decision: String(done.r.decision), at: done.r.at, message: `This change was already audited for the ${t.role} role (${String(done.r.decision)}). A valid verdict is final for the same change: change the work to audit it again.` }
  }
  const pendings = mine.filter(({ r }) => r.type === 'subagent_pending' && typeof r.code_sha256 === 'string')
  const pendingRecord = pendings.filter(({ r }) => codeState(t.records, String(r.code_sha256), nowOf(deps)).state === 'open').at(-1) ?? pendings.at(-1)
  if (pendingRecord !== undefined) {
    const codeSha256 = String(pendingRecord.r.code_sha256)
    const state = codeState(t.records, codeSha256, nowOf(deps))
    const declare = async (failed: string): Promise<RunOutcome> => {
      const fresh = loadAuditorState(projectRoot, recordDeps(deps))
      const records = fresh.unreadable === null ? fresh.records : t.records
      const latest = codeState(records, codeSha256, nowOf(deps))
      if (latest.state === 'closed' && latest.by === 'verdict') return runAuditor(projectRoot, config, deps, { ok: true, t: { ...t, records } })
      if (latest.state !== 'none' && records.some((r, i) => i > latest.index && sameTarget(r, t) && fellFrom(r, 2))) {
        return { status: 'no_subagent', message: `The failure of the auditor subagent for this change is already recorded. Do the role yourself: call rsct_auditor_self_review${t.range !== null ? ` with role "acceptance" and source "${t.range.source}"` : ''}.` }
      }
      const reason = failed.trim().slice(0, SUBAGENT_FAILED_MAX)
      const safe = someLineLooksSecret(reason, compileExtraPatterns(config?.secrets_extra_patterns ?? []).compiled) ? 'withheld: it looked like a credential' : reason
      const closed = closeCode(projectRoot, t, codeSha256, 'subagent_unavailable', { declared_by: 'agent', reason: safe }, deps)
      if (!closed.ok) return { status: 'record_failed', message: `The failure of the subagent could not be recorded (${closed.reason}). Call rsct_auditor_run again.` }
      return fallToSelf(projectRoot, t, [{ level: 2, cause: 'subagent_unavailable', detail: `declared by the agent: ${safe}` }], null, deps, true)
    }
    if (state.state === 'closed' && state.by !== 'verdict' && request.subagentFailed !== undefined) return declare(request.subagentFailed)
    if (state.state === 'open' || state.state === 'expired') {
      if (request.subagentFailed !== undefined) return declare(request.subagentFailed)
      if (state.state === 'expired' || (startedRecord(t.records, state.index, codeSha256) === undefined && tooLateToStart(state.record, nowOf(deps), SUBAGENT_HANDOUT_MARGIN_MS))) {
        const closed = closeCode(projectRoot, t, codeSha256, 'subagent_timeout', {}, deps)
        if (!closed.ok) return { status: 'record_failed', message: `The end of the subagent's time could not be recorded (${closed.reason}). Call rsct_auditor_run again.` }
      } else {
        const pending = readPending(projectRoot, codeSha256)
        if (pending.state === 'present' && pending.sha === state.record.package_sha256) {
          return startedRecord(t.records, state.index, codeSha256) !== undefined ? startedOutcome(t, String(state.record.until)) : subagentOutcome(t, pending.pending.code, String(state.record.until))
        }
        if (pending.state === 'absent' && request.reread !== codeSha256) {
          const fresh = loadAuditorState(projectRoot, recordDeps(deps))
          if (fresh.unreadable === null && codeState(fresh.records, codeSha256, nowOf(deps)).state !== 'open') {
            return runAuditor(projectRoot, config, deps, { ok: true, t: { ...t, records: fresh.records, rejections: fresh.rejections } }, { ...request, reread: codeSha256 })
          }
        }
        const flagged = appendAuditorRecord(projectRoot, 'tampered', t.specSlug, { what: 'pending', role: t.role, artifact_hash: t.artifactHash, code_sha256: codeSha256, path: `pending/${codeSha256}.json` }, recordDeps(deps))
        if (!flagged.ok) return { status: 'record_failed', message: `The change to the subagent's package could not be recorded (${flagged.reason}). Call rsct_auditor_run again.` }
        noteTampered(projectRoot, 'pending', t.specSlug, recordDeps(deps))
        removePending(projectRoot, codeSha256)
      }
    }
  }
  if (request.subagentFailed !== undefined) {
    if (mine.some(({ r }) => fellFrom(r, 2))) {
      return { status: 'no_subagent', message: `The auditor and its subagent already failed for this change, so there is nothing to declare failed. Do the role yourself: call rsct_auditor_self_review${t.range !== null ? ` with role "acceptance" and source "${t.range.source}"` : ''}.` }
    }
    return { status: 'no_subagent', message: `No auditor subagent is waiting for this change, so there is nothing to declare failed. Call ${runCall(t)} without subagent_failed.` }
  }
  const previous = previousBlocks(t.records, t.role, t.specSlug, t.range?.planHash ?? null)
  const one = request.levelOneFell ?? (await firstLevel(projectRoot, config, t, mine, previous, deps))
  if ('status' in one) return one
  const two = await levelTwo(projectRoot, config, t, previous, deps)
  if ('recordFailed' in two) return { status: 'record_failed', message: `The auditor records could not be written (${two.recordFailed}), so the subagent was not prepared. Call rsct_auditor_run again.` }
  if (two.ok) return subagentOutcome(t, two.code, two.until)
  if ('running' in two) return runAuditor(projectRoot, config, deps, { ok: true, t: { ...t, ...two.running } }, { levelOneFell: one })
  const secondFall = appendAuditorRecord(projectRoot, 'fallback', t.specSlug, { role: t.role, artifact_hash: t.artifactHash, from_level: 2, to_level: 3, cause: two.cause }, recordDeps(deps))
  if (!secondFall.ok) return { status: 'record_failed', message: `The fall to the next level could not be recorded (${secondFall.reason}). Call rsct_auditor_run again.` }
  return fallToSelf(projectRoot, t, [{ level: 1, cause: one.cause, detail: one.detail }, { level: 2, cause: two.cause, detail: two.detail }], one.model, deps)
}

async function firstLevel(projectRoot: string, config: RsctConfig | null, t: Target, mine: Array<{ r: AuditorRecord; i: number }>, previous: PreviousBlock[], deps: AuditorRunDeps): Promise<RunOutcome | { cause: string; detail: string; model: string | null }> {
  const started = mine.filter(({ r }) => r.type === 'run_started').at(-1)
  if (started !== undefined && typeof started.r.until === 'string' && Date.parse(started.r.until) > nowOf(deps).getTime() && !mine.some(({ r, i }) => i > started.i && r.type === 'fallback')) {
    return { status: 'in_progress', role: t.role, artifact_hash: t.artifactHash, until: started.r.until, message: `An audit of this change for the ${t.role} role is already running (until ${started.r.until} at the latest). Wait for it instead of calling again.` }
  }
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
  const firstFall = appendAuditorRecord(projectRoot, 'fallback', t.specSlug, { role: t.role, artifact_hash: t.artifactHash, from_level: 1, to_level: 2, cause: one.cause }, recordDeps(deps))
  if (!firstFall.ok) return { status: 'record_failed', message: `The fall to the next level could not be recorded (${firstFall.reason}). Call rsct_auditor_run again.` }
  return { cause: one.cause, detail: one.detail, model: one.model }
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
  const fell = (from: 1 | 2): boolean => mine.some((r) => fellFrom(r, from))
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
