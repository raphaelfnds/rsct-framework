import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { planArtifactHash, readPlanArtifact } from './auditor-hash.js'
import { effectiveTier, planFolder } from './auditor-plan.js'
import { effectiveAuditor } from './auditor-project.js'
import type { AuditorRole } from './auditor-provider.js'
import { appendAuditorRecord, auditorStateDir, fellFrom, lastIndexOf, placeReason, projectIdentity, type AuditorDeps, type AuditorRecord } from './auditor-records.js'
import { recordDeps, resolveTarget, type AuditorRunDeps, type Unavailable } from './auditor-run.js'
import { loadAuditorState } from './auditor-state.js'
import { auditorHome, clearAuditorNotices, noticeKey, readAuditorNotices, type AnchoredRejection, type AuditorNotice } from './auditor-store.js'
import { openSweepRepo, readStagedEntries, readStagedModes, type StagedMode } from './comment-sweep/git-reads.js'
import { specLabel } from './dialog-text.js'
import { gateDialogFooter } from './gate-dialog.js'
import { DIALOG_TEXT_LIMIT, promptYesNo } from './os-dialog.js'
import { readPhaseState, type PhaseVerificationBlock } from './phase-scope.js'

export type AuditorLockKind = 'auditor_verdict_missing' | 'auditor_rejected' | 'auditor_plan_changed'

export interface AuditorLock {
  reject_kind: AuditorLockKind
  reason: string
}

interface Ledger {
  records: readonly AuditorRecord[]
  rejections: readonly AnchoredRejection[]
}

export type Standing =
  | { ok: true; via: 'verdict' | 'released' | 'self_review' }
  | { ok: false; reject_kind: 'auditor_verdict_missing' | 'auditor_rejected'; reason: string; rejection: Record<string, unknown> | null }

interface Finding {
  severity: string
  title: string
  detail: string
  citation: { source: string } | null
}

function findingsOf(record: Record<string, unknown>): Finding[] {
  return Array.isArray(record.findings) ? (record.findings as Finding[]) : []
}

function blocksOf(record: Record<string, unknown>): Finding[] {
  return findingsOf(record).filter((f) => f.severity === 'block')
}

function short(hash: string): string {
  return hash.slice(0, 12)
}

function subject(role: AuditorRole): string {
  return role === 'pm' ? 'plan' : 'change'
}

export function roleStanding(ledger: Ledger, specSlug: string | null, role: AuditorRole, hash: string): Standing {
  const slugOk = (recorded: unknown): boolean => specSlug === null || recorded === specSlug
  const mine = ledger.records.filter((r) => slugOk(r.spec_slug) && r.role === role && r.artifact_hash === hash)
  const rejections: Array<Record<string, unknown>> = [
    ...ledger.rejections.filter((a) => slugOk(a.spec_slug) && a.role === role && a.artifact_hash === hash),
    ...mine.filter((r) => r.type === 'verdict' && r.decision === 'reject'),
  ]
  if (rejections.length > 0) {
    const sigs = new Set(rejections.map((r) => r.sig))
    if (mine.some((r) => r.type === 'released' && sigs.has(r.verdict_sig))) return { ok: true, via: 'released' }
    const rejection = rejections[rejections.length - 1]!
    const titles = blocksOf(rejection).map((f) => specLabel(String(f.title), 120))
    return {
      ok: false,
      reject_kind: 'auditor_rejected',
      reason: `The auditor rejected the ${role} step for the current ${subject(role)} (sha256 ${short(hash)})${titles.length > 0 ? `: ${titles.join('; ')}` : ''}. Fix each block and call rsct_auditor_run again, or ask the developer to release the rejection (rsct_auditor_release).`,
      rejection,
    }
  }
  if (mine.some((r) => r.type === 'verdict' && r.decision === 'approve' && (r.level === 1 || r.level === 2))) return { ok: true, via: 'verdict' }
  const fell = (level: 1 | 2): boolean => mine.some((r) => fellFrom(r, level))
  if (fell(1) && fell(2)) {
    if (mine.some((r) => r.type === 'self_review')) return { ok: true, via: 'self_review' }
    return {
      ok: false,
      reject_kind: 'auditor_verdict_missing',
      reason: `The auditor and the subagent failed for the ${role} role of the current ${subject(role)} (sha256 ${short(hash)}): do the role yourself with rsct_auditor_self_review, then send your review with it.`,
      rejection: null,
    }
  }
  return {
    ok: false,
    reject_kind: 'auditor_verdict_missing',
    reason: `The ${role} role has no verdict for the current ${subject(role)} (sha256 ${short(hash)}). Call rsct_auditor_run; when the auditor cannot do the role, its answer says how to do it yourself.`,
    rejection: null,
  }
}

function unreadableLock(message: string): AuditorLock {
  return { reject_kind: 'auditor_verdict_missing', reason: `${message} With the auditor on, this step needs the auditor's record of it.` }
}

export function phaseLock(projectRoot: string, deps: AuditorRunDeps = {}): AuditorLock | null {
  const target = resolveTarget(projectRoot, deps)
  if (!target.ok) {
    if (target.status === 'plan_changed') return { reject_kind: 'auditor_plan_changed', reason: target.message }
    if (target.status === 'unreadable') return unreadableLock(target.message)
    return null
  }
  const t = target.t
  if (t.role === 'reviewer') {
    const startedAt = lastIndexOf(t.records, (r) => r.type === 'review_started' && r.spec_slug === t.specSlug)
    const started = startedAt > t.frozenAt ? t.records[startedAt] : undefined
    const startHash = typeof started?.change_hash === 'string' ? started.change_hash : null
    if (startHash === null) {
      return {
        reject_kind: 'auditor_verdict_missing',
        reason: `This REVIEW of '${t.specSlug}' has no record of the change it started from, so RSCT cannot tell whether the qa role saw this code. Discard the phase (rsct_phase_abandon) and start the REVIEW again.`,
      }
    }
    const qa = roleStanding(t, t.specSlug, 'qa', startHash)
    if (!qa.ok) {
      return qa.reject_kind === 'auditor_rejected'
        ? {
            reject_kind: 'auditor_rejected',
            reason: `The qa role rejected the change this REVIEW started from (sha256 ${short(startHash)}). Here rsct_auditor_run and rsct_auditor_release act on the reviewer: discard the REVIEW (rsct_phase_abandon), run the T again (fix each block, or ask the developer to release the qa rejection there), then start the REVIEW again.`,
          }
        : {
            reject_kind: 'auditor_verdict_missing',
            reason: `The code changed after the T, or the T closed without the qa role: no qa verdict covers the change this REVIEW started from (sha256 ${short(startHash)}). Run the T again with its qa audit, then start the REVIEW again.`,
          }
    }
  }
  const standing = roleStanding(t, t.specSlug, t.role, t.artifactHash)
  return standing.ok ? null : { reject_kind: standing.reject_kind, reason: standing.reason }
}

export function recordReviewStart(projectRoot: string, deps: AuditorRunDeps = {}): string | null {
  const target = resolveTarget(projectRoot, deps)
  if (!target.ok) {
    if (target.status === 'off' || target.status === 'no_role' || target.status === 'not_required') return null
    return `⚠ Auditor: this REVIEW could not record the change it starts from (${target.message}); rsct_phase_review_complete refuses until a REVIEW start records it.`
  }
  const t = target.t
  const recorded = appendAuditorRecord(projectRoot, 'review_started', t.specSlug, { change_hash: t.artifactHash }, recordDeps(deps))
  return recorded.ok
    ? `Auditor: this REVIEW starts from the change sha256 ${short(t.artifactHash)}; the qa role of the T must cover that change, and the reviewer role closes the REVIEW.`
    : `⚠ Auditor: this REVIEW could not record the change it starts from (${recorded.reason}); rsct_phase_review_complete refuses until a REVIEW start records it.`
}

export function planLock(projectRoot: string, specSlug: string, planSlug: string | null, verification: PhaseVerificationBlock | undefined, deps: AuditorDeps = {}): AuditorLock | null {
  if (verification?.completed_at === undefined) return null
  const auditor = effectiveAuditor(projectRoot)
  if (!auditor.enabled) return null
  const tier = effectiveTier(verification.spec_tier)
  if ((tier !== 'standard' && tier !== 'complex') || !auditor.tiers.includes(tier)) return null
  const state = loadAuditorState(projectRoot, deps)
  if (state.unreadable !== null) return unreadableLock(`The auditor records could not be read (${state.unreadable}).`)
  const hash = readPlanArtifact(projectRoot, planSlug, specSlug)?.hash ?? planArtifactHash(null, null)
  const standing = roleStanding(state, specSlug, 'pm', hash)
  if (standing.ok) return null
  if (standing.reject_kind === 'auditor_rejected') return { reject_kind: 'auditor_rejected', reason: standing.reason }
  return {
    reject_kind: 'auditor_verdict_missing',
    reason: `No pm verdict covers the plan this code start freezes for '${specSlug}' (sha256 ${short(hash)}): the plan changed after the V, the V named another plan, or the V closed without the pm role. Run the V again with the plan this code start names.`,
  }
}

function readManifestEntries(projectRoot: string, hash: string): Set<string> | null {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null
  const dir = auditorStateDir(projectRoot)
  if (dir === null) return null
  let text: string
  try {
    text = readFileSync(join(dir, 'manifests', hash), 'utf8')
  } catch {
    return null
  }
  if (createHash('sha256').update(text, 'utf8').digest('hex') !== hash) return null
  const parts = text.length === 0 ? [] : text.split('\0')
  if (parts.length % 3 !== 0) return null
  const out = new Set<string>()
  for (let i = 0; i < parts.length; i += 3) out.add(`${parts[i] === 'deleted' ? 'D' : 'P'}\0${parts[i + 1]}\0${parts[i + 2]}`)
  return out
}

const NO_MODE = '000000'
const GITLINK = '160000'

function modeUnproven(m: StagedMode): boolean {
  if (m.oldMode === GITLINK || m.newMode === GITLINK) return true
  if (m.oldMode === NO_MODE) return m.newMode === '100755'
  return m.newMode !== NO_MODE && m.newMode !== m.oldMode
}

function pathList(paths: readonly string[]): string {
  return `${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ', …' : ''}`
}

export function tokenProof(projectRoot: string, tree: string | null, deps: AuditorRunDeps = {}): { ok: true } | { ok: false; reason: string } {
  if (!effectiveAuditor(projectRoot).enabled) return { ok: true }
  const repo = openSweepRepo(projectRoot)
  const staged = repo === null ? null : readStagedEntries(repo, tree)
  const modes = repo === null ? null : readStagedModes(repo, tree)
  if (staged === null || modes === null) return { ok: false, reason: 'git could not list what this commit carries, so RSCT cannot check it against the auditor\'s verdicts' }
  const unrecorded = modes.filter(modeUnproven).map((m) => m.path)
  if (unrecorded.length > 0) {
    return { ok: false, reason: `${unrecorded.length} entry(ies) in this commit change a submodule pointer or a file mode, which the auditor's manifests do not record (${pathList(unrecorded)})` }
  }
  const specSlug = readPhaseState(projectRoot).state?.spec_slug
  if (specSlug === undefined) return { ok: false, reason: 'no task is recorded in .rsct/phase-state.json, so no verdict of a task can cover this commit' }
  const state = loadAuditorState(projectRoot, recordDeps(deps))
  if (state.unreadable !== null) return { ok: false, reason: `the auditor records could not be read (${state.unreadable})` }
  const folder = planFolder(projectRoot)
  if (folder === null) return { ok: false, reason: placeReason(projectRoot) }
  const frozenAt = lastIndexOf(state.records, (r) => r.type === 'plan_frozen' && r.spec_slug === specSlug && r.folder === folder)
  if (frozenAt < 0) return { ok: false, reason: `task '${specSlug}' has no frozen plan in the auditor records, so no verdict of it can cover this commit` }
  const task = state.records.slice(frozenAt + 1).filter((r) => r.spec_slug === specSlug)
  const startedAt = lastIndexOf(state.records, (r) => r.type === 'review_started' && r.spec_slug === specSlug)
  const startHash = startedAt >= 0 && typeof state.records[startedAt]!.change_hash === 'string' ? String(state.records[startedAt]!.change_hash) : null
  const startQa = startHash === null ? null : roleStanding(state, specSlug, 'qa', startHash)
  if (task.some((r) => r.type === 'self_review' && (r.role === 'qa' || r.role === 'reviewer')) || (startQa?.ok === true && startQa.via === 'self_review')) {
    return { ok: false, reason: `the qa or reviewer role of task '${specSlug}' was done by the agent itself (rsct_auditor_self_review)` }
  }
  const rejected = new Set(state.rejections.filter((a) => a.spec_slug === specSlug && a.role === 'reviewer').map((a) => a.artifact_hash))
  const proven = new Set<string>()
  for (const r of task) {
    if (r.role !== 'reviewer' || typeof r.manifest !== 'string') continue
    const approved = r.type === 'verdict' && r.decision === 'approve' && (r.level === 1 || r.level === 2) && !rejected.has(String(r.artifact_hash))
    if (!approved && r.type !== 'released') continue
    const qa = roleStanding(state, specSlug, 'qa', String(r.artifact_hash))
    if (qa.ok && qa.via === 'self_review') return { ok: false, reason: `the qa role of a change of task '${specSlug}' the reviewer passed was done by the agent itself (rsct_auditor_self_review)` }
    for (const entry of readManifestEntries(projectRoot, r.manifest) ?? []) proven.add(entry)
  }
  const missing = staged.filter((e) => !proven.has(e.status === 'deleted' ? `D\0${e.path}\0${e.headBlob ?? ''}` : `P\0${e.path}\0${e.stagedBlob ?? ''}`)).map((e) => e.path)
  if (missing.length === 0) return { ok: true }
  return {
    ok: false,
    reason: `${missing.length} file(s) in this commit are not in a change of task '${specSlug}' that the auditor's reviewer approved or the developer released since its code start (${pathList(missing)}): a role done by the agent itself, or a file changed after the verdict`,
  }
}

const NOTICES_SHOWN = 10

function noticeLine(n: AuditorNotice): string {
  if (n.kind === 'tampered') {
    return `RSCT found the auditor state changed by hand (${n.cause})${n.spec_slug.length > 0 ? ` in task '${n.spec_slug}'` : ''} and set it aside; what it allowed was dropped (${n.at})`
  }
  if (n.level === 2) return `${n.role} of '${n.spec_slug}': the auditor failed (${n.cause}); the rsct-auditor subagent did the role in its place (${n.at})`
  return `${n.role} of '${n.spec_slug}': the auditor${n.model === null ? '' : ` (${n.model})`} and the auditor subagent failed (${n.cause}${n.declared_by === 'agent' ? ', declared by the agent' : ''}); the agent did the role itself, without guarantee (${n.at})`
}

export interface PendingNotices {
  text: string
  shown: AuditorNotice[]
}

export function pendingNotices(projectRoot: string, deps: AuditorRunDeps = {}): PendingNotices {
  if (!effectiveAuditor(projectRoot).enabled) return { text: '', shown: [] }
  const project = projectIdentity(projectRoot)
  if (project === null) return { text: 'Auditor: the notices of this repository cannot be read while git cannot confirm the repository.', shown: [] }
  const all = readAuditorNotices(project, deps.home ?? auditorHome())
  if (all.length === 0) return { text: '', shown: [] }
  const shown = all.slice(0, NOTICES_SHOWN)
  const lines = shown.map((n) => `• ${specLabel(noticeLine(n), 400)}`)
  if (all.length > shown.length) lines.push(`… and ${all.length - shown.length} more, shown in the next dialog`)
  return { text: `Auditor, not shown before:\n${lines.join('\n')}`, shown }
}

export function windowShown(approved: boolean, channel: string | null, rejectKind: string | null): boolean {
  return approved ? channel === 'windows' || channel === 'macos' || channel === 'linux-zenity' : rejectKind === 'dialog_no'
}

export function markNoticesShown(projectRoot: string, shown: readonly AuditorNotice[], deps: AuditorRunDeps = {}): void {
  if (shown.length === 0) return
  const cleared = clearAuditorNotices(projectIdentity(projectRoot), shown, deps.home ?? auditorHome())
  if (!cleared.ok) return
  appendAuditorRecord(projectRoot, 'shown', null, { notices: shown.map((n) => createHash('sha256').update(noticeKey(n), 'utf8').digest('hex')) }, recordDeps(deps))
}

export const MAX_RELEASE_REASON = 1000
const BLOCK_SHOWN = 600

export type ReleaseOutcome =
  | Unavailable
  | { status: 'nothing_to_release' | 'already_released' | 'declined' | 'no_channel' | 'record_failed'; message: string }
  | { status: 'released'; role: AuditorRole; artifact_hash: string; message: string }

function releaseMessage(projectRoot: string, role: AuditorRole, specSlug: string, hash: string, rejection: Record<string, unknown>, reason: string): string {
  const model = typeof rejection.model === 'string' ? ` (${specLabel(rejection.model, 100)})` : ''
  const who = rejection.mode === 'subagent' ? 'The auditor subagent (the same model as the agent, in its own context)' : `The auditor${model}`
  const head =
    `${who} rejected the ${role} step of '${specLabel(specSlug, 100)}' (sha256 ${short(hash)}). ` +
    'Yes = release the rejection: the phase may close with these blocks open, recorded as released by you. No = keep the rejection.' +
    gateDialogFooter(projectRoot)
  const tail = `\n\nAgent's reason for the release: "${specLabel(reason, MAX_RELEASE_REASON)}"`
  const blocks = blocksOf(rejection)
  const notes = findingsOf(rejection).length - blocks.length
  const noteLine = notes > 0 ? `\n${notes} note(s) not shown: they never block.` : ''
  let room = DIALOG_TEXT_LIMIT - head.length - tail.length - noteLine.length - 200
  const lines: string[] = []
  for (const b of blocks) {
    const cited = b.citation !== null && typeof b.citation?.source === 'string' ? ` (cites ${b.citation.source})` : ''
    const line = `• ${specLabel(`${b.title}: ${b.detail}${cited}`, BLOCK_SHOWN)}`
    if (line.length + 1 > room) break
    room -= line.length + 1
    lines.push(line)
  }
  const left = blocks.length - lines.length
  return `${head}\n\nBlocks:\n${lines.join('\n')}${left > 0 ? `\n… and ${left} more block(s), in the auditor report` : ''}${noteLine}${tail}`
}

export async function releaseRejection(projectRoot: string, reason: string, deps: AuditorRunDeps = {}): Promise<ReleaseOutcome> {
  const target = resolveTarget(projectRoot, deps)
  if (!target.ok) return { status: target.status, message: target.message }
  const t = target.t
  const standing = roleStanding(t, t.specSlug, t.role, t.artifactHash)
  if (standing.ok) {
    return standing.via === 'released'
      ? { status: 'already_released', message: `The developer already released the rejection of the current ${subject(t.role)} for the ${t.role} role.` }
      : { status: 'nothing_to_release', message: `The ${t.role} role is not rejected for the current ${subject(t.role)}: there is nothing to release.` }
  }
  if (standing.rejection === null) return { status: 'nothing_to_release', message: `${standing.reason} There is no rejection to release.` }
  const rejection = standing.rejection
  const dialog = await (deps.promptFn ?? promptYesNo)({ title: 'RSCT — release an auditor rejection', message: releaseMessage(projectRoot, t.role, t.specSlug ?? '', t.artifactHash, rejection, reason) })
  if (dialog.response === 'no') return { status: 'declined', message: 'The developer kept the rejection. Fix each block and call rsct_auditor_run again.' }
  if (dialog.response !== 'yes') {
    return { status: 'no_channel', message: `No desktop dialog answered (${dialog.response}${dialog.error !== undefined ? `: ${dialog.error}` : ''}). A rejection is released only by the developer in that dialog: fix each block and call rsct_auditor_run again.` }
  }
  const recorded = appendAuditorRecord(
    projectRoot,
    'released',
    t.specSlug,
    {
      role: t.role,
      artifact_hash: t.artifactHash,
      verdict_sig: rejection.sig,
      findings: blocksOf(rejection).map((f) => String(f.title)),
      reason,
      reason_by: 'agent',
      manifest: typeof rejection.manifest === 'string' ? rejection.manifest : null,
    },
    recordDeps(deps),
  )
  if (!recorded.ok) return { status: 'record_failed', message: `The developer released the rejection, but it could not be recorded (${recorded.reason}). Call rsct_auditor_release again.` }
  return { status: 'released', role: t.role, artifact_hash: t.artifactHash, message: `The developer released the rejection of the ${t.role} role for the current ${subject(t.role)}; the phase may close.` }
}
