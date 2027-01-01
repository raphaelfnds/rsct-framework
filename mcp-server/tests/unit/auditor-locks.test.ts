import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeManifest, readPlanArtifact } from '../../src/lib/auditor-hash.js'
import { markNoticesShown, pendingNotices, phaseLock, roleStanding, tokenProof } from '../../src/lib/auditor-locks.js'
import { freezePlan } from '../../src/lib/auditor-plan.js'
import { appendAuditorRecord, auditorStateDir, projectIdentity, readAuditorRecords, type AuditorRecord, type AuditorRecordType } from '../../src/lib/auditor-records.js'
import type { AuditorRunDeps } from '../../src/lib/auditor-run.js'
import { loadAuditorState } from '../../src/lib/auditor-state.js'
import { addAuditorNotice, anchorRejection, auditorDir, readAuditorNotices, type AnchoredRejection } from '../../src/lib/auditor-store.js'
import { pendingDir, pendingNames, readPending, removePending, sweepPending, waitingDir } from '../../src/lib/auditor-subagent.js'
import { auditorContext } from '../../src/tools/load-context.js'
import { DIALOG_TEXT_LIMIT, type DialogOptions, type DialogResult } from '../../src/lib/os-dialog.js'
import type { PlanAuthorizationBlock } from '../../src/lib/phase-scope.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { stopPointHint } from '../../src/lib/run-alone.js'
import { auditorReleaseHandler } from '../../src/tools/auditor-release.js'
import { phaseCodeStartHandler } from '../../src/tools/phase-code-start.js'
import { phaseReviewCompleteHandler } from '../../src/tools/phase-review-complete.js'
import { phaseReviewStartHandler } from '../../src/tools/phase-review-start.js'
import { phaseTestCompleteHandler } from '../../src/tools/phase-test-complete.js'
import { phaseVerificationCompleteHandler } from '../../src/tools/phase-verification-complete.js'
import { phaseVerificationStartHandler } from '../../src/tools/phase-verification-start.js'
import { requestCommitHandler } from '../../src/tools/request-commit.js'
import { recordMint } from '../plan-token-fixture.js'

const NOW = new Date('2026-12-22T10:00:00.000Z')

let base: string
let root: string
let home: string
let dialogs: DialogOptions[]

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.no-hooks', ...args], { cwd: root, stdio: 'pipe' }).toString('utf8').trim()
}

function put(rel: string, text: string): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function settings(auditor: unknown = { enabled: true }): void {
  put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor }))
}

function switchedOff(): void {
  settings({ enabled: false })
  git('add', '.rsct.json')
  git('commit', '-q', '-m', 'auditor off', '--', '.rsct.json')
}

function deps(over: Partial<AuditorRunDeps> = {}): AuditorRunDeps {
  return { home, now: () => NOW, ...over }
}

function rec(type: AuditorRecordType, body: Record<string, unknown>, specSlug: string | null = 'feat'): AuditorRecord {
  const out = appendAuditorRecord(root, type, specSlug, body, { home, now: NOW })
  if (!out.ok) throw new Error(out.reason)
  return out.record
}

function records(type?: string): Array<Record<string, unknown>> {
  return readAuditorRecords(root, { home, now: NOW }).records.filter((r) => type === undefined || r.type === type) as Array<Record<string, unknown>>
}

function phase(name: string, extra: Record<string, unknown> = {}): void {
  put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', phase: name, ...extra }))
}

const PLAN = '# Plan\n\n| Status | draft |\n\n## Plan steps\n\n1. Stamp events in UTC.\n'

function frozen(tier = 'complex'): string {
  put('plan_feat.md', PLAN)
  const out = freezePlan(root, { planSlug: null, specSlug: 'feat', tier: tier as 'complex' }, { home, now: NOW })
  if (!out.ok || out.hash === null) throw new Error('not frozen')
  return out.hash
}

function changeNow(): string {
  const plan = records('plan_frozen').at(-1)?.plan_hash
  const out = changeManifest(root, typeof plan === 'string' ? plan : null)
  if (!out.ok) throw new Error(out.reason)
  return out.hash
}

function approved(role: string, hash: string, extra: Record<string, unknown> = {}, specSlug = 'feat'): AuditorRecord {
  return rec('verdict', { role, level: 1, decision: 'approve', artifact_hash: hash, findings: [], ...extra }, specSlug)
}

const BLOCK = { severity: 'block', title: 'Local time', detail: 'stamp uses local time', citation: { source: 'CONVENTIONS.md', excerpt: 'Store every timestamp in UTC.', ref: 'Time' } }

function rejected(role: string, hash: string, findings: unknown[] = [BLOCK]): AuditorRecord {
  return rec('verdict', { role, level: 1, decision: 'reject', artifact_hash: hash, findings })
}

function answer(response: DialogResult['response']): (o: DialogOptions) => Promise<DialogResult> {
  return async (o) => {
    dialogs.push(o)
    return { response, channel: response === 'yes' || response === 'no' ? 'windows' : 'none' }
  }
}

function approval(scope: string, secondsAgo = 10): Record<string, string> {
  return { timestamp: new Date(NOW.getTime() - secondsAgo * 1000).toISOString(), action_scope: scope, reason: 'the developer reviewed this step with me' }
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-locks-')))
  root = join(base, 'proj')
  home = join(base, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  dialogs = []
  git('init', '-q')
  settings()
  put('.gitignore', '.rsct/\nplan_*.md\nspec_*.md\nprogress_*.md\n')
  put('README.md', '# app\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

function plain(fields: Record<string, unknown>): AuditorRecord {
  return { v: 1, at: NOW.toISOString(), project: 'p', secret_id: 's', spec_slug: 'feat', sig: createHash('sha256').update(JSON.stringify(fields)).digest('hex'), ...fields } as AuditorRecord
}

describe('the standing of a role', () => {
  it('passes an approving verdict only for its own change and task', () => {
    const ok = plain({ type: 'verdict', role: 'qa', artifact_hash: 'h1', decision: 'approve', level: 1 })
    expect(roleStanding({ records: [ok], rejections: [] }, 'feat', 'qa', 'h1')).toEqual({ ok: true, via: 'verdict' })
    const other = roleStanding({ records: [ok], rejections: [] }, 'feat', 'qa', 'h2')
    expect(other, 'mutation: an approval of another change counted').toMatchObject({ ok: false, reject_kind: 'auditor_verdict_missing' })
    expect(roleStanding({ records: [ok], rejections: [] }, 'other', 'qa', 'h1').ok, 'mutation: an approval of another task counted').toBe(false)
    expect(roleStanding({ records: [ok], rejections: [] }, 'feat', 'reviewer', 'h1').ok, 'mutation: an approval of another role counted').toBe(false)
    if (!other.ok) expect(other.reason).toContain('Call rsct_auditor_run')
    const own = plain({ type: 'verdict', role: 'qa', artifact_hash: 'h1', decision: 'approve', level: 3 })
    expect(roleStanding({ records: [own], rejections: [] }, 'feat', 'qa', 'h1').ok, 'mutation: an approval of another level counted').toBe(false)
  })

  it('holds a rejection until the developer releases that very rejection', () => {
    const no = plain({ type: 'verdict', role: 'qa', artifact_hash: 'h1', decision: 'reject', findings: [BLOCK] })
    const held = roleStanding({ records: [no], rejections: [] }, 'feat', 'qa', 'h1')
    expect(held, 'mutation: a rejection lets the phase through').toMatchObject({ ok: false, reject_kind: 'auditor_rejected' })
    if (!held.ok) expect(held.reason).toContain('Local time')
    const elsewhere = plain({ type: 'released', role: 'qa', artifact_hash: 'h1', verdict_sig: 'f'.repeat(64) })
    expect(roleStanding({ records: [no, elsewhere], rejections: [] }, 'feat', 'qa', 'h1').ok, 'mutation: a release of another rejection accepted').toBe(false)
    const freed = plain({ type: 'released', role: 'qa', artifact_hash: 'h1', verdict_sig: no.sig })
    expect(roleStanding({ records: [no, freed], rejections: [] }, 'feat', 'qa', 'h1')).toEqual({ ok: true, via: 'released' })
  })

  it('takes the agent\'s own review only after both falls', () => {
    const one = plain({ type: 'fallback', role: 'qa', artifact_hash: 'h1', from_level: 1, to_level: 2 })
    const two = plain({ type: 'fallback', role: 'qa', artifact_hash: 'h1', from_level: 2, to_level: 3 })
    const own = plain({ type: 'self_review', role: 'qa', artifact_hash: 'h1' })
    expect(roleStanding({ records: [one, own], rejections: [] }, 'feat', 'qa', 'h1').ok, 'mutation: the agent\'s own review taken before both falls').toBe(false)
    const asked = roleStanding({ records: [one, two], rejections: [] }, 'feat', 'qa', 'h1')
    expect(asked, 'mutation: both falls pass with no review').toMatchObject({ ok: false, reject_kind: 'auditor_verdict_missing' })
    if (!asked.ok) expect(asked.reason).toContain('rsct_auditor_self_review')
    expect(roleStanding({ records: [one, two, own], rejections: [] }, 'feat', 'qa', 'h1')).toEqual({ ok: true, via: 'self_review' })
  })

  it('counts a rejection kept in the key folder over an approval in the records', () => {
    const ok = plain({ type: 'verdict', role: 'qa', artifact_hash: 'h1', decision: 'approve', level: 1 })
    const kept = { type: 'verdict', spec_slug: 'feat', role: 'qa', artifact_hash: 'h1', decision: 'reject', sig: 'a'.repeat(64), findings: [BLOCK] } as AnchoredRejection
    expect(roleStanding({ records: [ok], rejections: [kept] }, 'feat', 'qa', 'h1'), 'mutation: a rejection kept in the key folder ignored').toMatchObject({ ok: false, reject_kind: 'auditor_rejected' })
    const elsewhere = { ...kept, spec_slug: 'other' } as AnchoredRejection
    expect(roleStanding({ records: [ok], rejections: [elsewhere] }, 'feat', 'qa', 'h1').ok, 'mutation: a kept rejection of another task held this one').toBe(true)
    const freed = plain({ type: 'released', role: 'qa', artifact_hash: 'h1', verdict_sig: kept.sig })
    expect(roleStanding({ records: [ok, freed], rejections: [kept] }, 'feat', 'qa', 'h1').ok).toBe(true)
  })
})

describe('the T waits for the qa', () => {
  let tries = 0
  async function closeT(promptFn = answer('yes')): Promise<Awaited<ReturnType<typeof phaseTestCompleteHandler>>> {
    tries += 1
    return phaseTestCompleteHandler({ project_root: root, spec_ref: 'feat', dev_approval: approval('test_complete:spec_ref=feat', 10 + tries) }, { promptFn, now: NOW, auditorDeps: deps() })
  }

  it('refuses before any dialog without a qa for the change, and closes with one', async () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    const refused = await closeT()
    expect(refused.reject_kind, 'mutation: the T closes with no qa').toBe('auditor_verdict_missing')
    expect(dialogs, 'mutation: the lock after the dialog').toEqual([])
    approved('qa', changeNow())
    expect((await closeT()).status).toBe('completed')
    expect(dialogs).toHaveLength(1)
  })

  it('runs the checks of today before the lock', async () => {
    frozen()
    phase('code')
    const out = await closeT()
    expect(out.status).toBe('rejected')
    expect(out.reject_kind, 'mutation: the lock runs before the precheck').not.toMatch(/^auditor_/)
  })

  it('does not count the qa of an earlier change', async () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    approved('qa', changeNow())
    put('src/a.ts', 'export const a = 2\n')
    expect((await closeT()).reject_kind, 'mutation: a qa of an earlier change counted').toBe('auditor_verdict_missing')
  })

  it('also holds the close with no dialog of run alone', async () => {
    frozen()
    phase('test', { run_alone: { spec_slug: 'feat', approved_at: NOW.toISOString(), active: true, pending: [] } })
    put('src/a.ts', 'export const a = 1\n')
    const refused = await closeT()
    expect(refused.status, 'mutation: run alone closes the T with no qa').toBe('rejected')
    expect(refused.reject_kind).toBe('auditor_verdict_missing')
    approved('qa', changeNow())
    const deferred = await closeT()
    expect(deferred.status).toBe('deferred')
    expect(deferred.hints.join('\n'), 'mutation: run alone not told to run the reviewer before it stops').toContain('rsct_auditor_run done for the reviewer role')
  })

  it('stays out of the way with the auditor off and for a tier the project leaves out', async () => {
    switchedOff()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    expect((await closeT()).status, 'mutation: the lock runs with the auditor off').toBe('completed')
    expect(existsSync(join(root, '.rsct', 'auditor'))).toBe(false)
    expect(existsSync(join(home, '.rsct')), 'mutation: the home folder read with the auditor off').toBe(false)
    settings({ enabled: true, tiers: ['complex'] })
    frozen('standard')
    phase('test')
    expect((await closeT()).status, 'mutation: a tier the project leaves out locked').toBe('completed')
  })
})

describe('the plan the roles read', () => {
  it('refuses a task with no frozen plan, a plan changed after the code start, and lets the Status row change', () => {
    phase('test')
    expect(phaseLock(root, deps()), 'mutation: a task with no frozen plan audited').toMatchObject({ reject_kind: 'auditor_plan_changed' })
    frozen()
    put('plan_feat.md', PLAN.replace('UTC', 'local time'))
    const moved = phaseLock(root, deps())
    expect(moved, 'mutation: a plan changed after the code start accepted').toMatchObject({ reject_kind: 'auditor_plan_changed' })
    expect(moved?.reason).toContain('changed after the code phase started')
    put('plan_feat.md', PLAN.replace('| Status | draft |', '| Status | in-progress |'))
    expect(phaseLock(root, deps())?.reject_kind, 'mutation: the Status row counted as a plan change').toBe('auditor_verdict_missing')
  })

  it('sets aside a frozen copy that no longer matches, records it and tells the developer', () => {
    const hash = frozen()
    phase('test')
    const copy = join(auditorStateDir(root)!, 'plans', `${hash}.json`)
    writeFileSync(copy, readFileSync(copy, 'utf8').replace('UTC', 'local'), 'utf8')
    const lock = phaseLock(root, deps())
    expect(lock, 'mutation: a changed copy read').toMatchObject({ reject_kind: 'auditor_plan_changed' })
    expect(lock?.reason).toContain('set aside')
    expect(existsSync(copy), 'mutation: the changed copy left in place').toBe(false)
    expect(readdirSync(join(auditorStateDir(root)!, 'plans')).some((n) => n.startsWith(`${hash}.json.tampered-`))).toBe(true)
    expect(records('tampered'), 'mutation: the tampering not recorded').toMatchObject([{ what: 'frozen_plan' }])
    expect(readAuditorNotices(projectIdentity(root)!, home), 'mutation: the developer not told').toMatchObject([{ kind: 'tampered', cause: 'frozen_plan' }])
  })

  it('refuses a frozen copy that is gone, without calling it tampering', () => {
    const hash = frozen()
    phase('test')
    rmSync(join(auditorStateDir(root)!, 'plans', `${hash}.json`))
    const lock = phaseLock(root, deps())
    expect(lock, 'mutation: a gone copy audited anyway').toMatchObject({ reject_kind: 'auditor_plan_changed' })
    expect(lock?.reason).toContain('gone')
    expect(records('tampered'), 'mutation: a gone copy recorded as tampering').toEqual([])
  })
})

describe('the V and the code start need the pm', () => {
  function verifiedState(): void {
    put('plan_master.md', '# Plan master\n| Status | in-progress |\n')
    put('progress_master.md', '# progress\n')
    put('spec_feat.md', '# Spec\n')
    put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', verification: { spec_ref: 'feat', spec_tier: 'complex', plan_slug: 'master', started_at: '2026-12-22T09:00:00.000Z', completed_at: '2026-12-22T09:30:00.000Z' } }))
  }

  it('refuses the V before its dialog without a pm for the plan as it is now', async () => {
    put('plan_master.md', '# Plan master\n')
    put('spec_feat.md', '# Spec\n')
    await phaseVerificationStartHandler({ project_root: root, spec_ref: 'feat', spec_tier: 'complex', plan_slug: 'master' })
    const runId = (JSON.parse(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8')) as { verification: { findings_run_id: string } }).verification.findings_run_id
    const close = () => phaseVerificationCompleteHandler(
      { project_root: root, spec_ref: 'feat', findings_run_id: runId, findings_actions: [], dev_approval: approval('verification_complete:feat') },
      { promptFn: answer('yes'), now: NOW, auditorDeps: deps() },
    )
    const refused = await close()
    expect(refused.reject_kind, 'mutation: the V closes with no pm').toBe('auditor_verdict_missing')
    expect(dialogs).toEqual([])
    approved('pm', readPlanArtifact(root, 'master', 'feat')!.hash)
    expect((await close()).status).toBe('completed')
  })

  it('reports a block action before the lock', async () => {
    put('plan_master.md', '# Plan master\n')
    put('spec_feat.md', '# Spec\n')
    await phaseVerificationStartHandler({ project_root: root, spec_ref: 'feat', spec_tier: 'complex', plan_slug: 'master' })
    const runId = (JSON.parse(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8')) as { verification: { findings_run_id: string } }).verification.findings_run_id
    const out = await phaseVerificationCompleteHandler(
      { project_root: root, spec_ref: 'feat', findings_run_id: runId, findings_actions: [{ finding_id: 'v-1', action: 'block' }], dev_approval: approval('verification_complete:feat') },
      { promptFn: answer('yes'), now: NOW, auditorDeps: deps() },
    )
    expect(out.reject_kind, 'mutation: the lock runs before the block actions').toBe('block_actions_present')
  })

  it('does not ask a small task for the pm', () => {
    put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', phase: 'verification', verification: { spec_ref: 'feat', spec_tier: 'small' } }))
    expect(phaseLock(root, deps()), 'mutation: pm asked of a small task').toBeNull()
  })

  it('refuses the code start when the plan changed after the pm', async () => {
    verifiedState()
    approved('pm', readPlanArtifact(root, 'master', 'feat')!.hash)
    put('plan_master.md', '# Plan master, changed\n| Status | in-progress |\n')
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'master' }, { auditorDeps: { home, now: NOW } })
    expect(out.status, 'mutation: the code start skips the pm').toBe('auditor_gate_rejected')
    if (out.status !== 'auditor_gate_rejected') return
    expect(out.reject_kind).toBe('auditor_verdict_missing')
    expect(out.reason).toContain('Run the V again')
    put('plan_master.md', '# Plan master\n| Status | approved |\n')
    expect((await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'master' }, { auditorDeps: { home, now: NOW } })).status).toBe('started')
  })

  it('checks the pm against the plan the code start freezes, not the one the V named', async () => {
    put('plan_master.md', '# Plan master\n| Status | in-progress |\n')
    put('progress_master.md', '# progress\n')
    put('spec_feat.md', '# Spec\n')
    put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', verification: { spec_ref: 'feat', spec_tier: 'complex', started_at: '2026-12-22T09:00:00.000Z', completed_at: '2026-12-22T09:30:00.000Z' } }))
    approved('pm', readPlanArtifact(root, null, 'feat')!.hash)
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'master' }, { auditorDeps: { home, now: NOW } })
    expect(out.status === 'auditor_gate_rejected' ? out.reject_kind : out.status, 'mutation: a master plan the pm never saw frozen').toBe('auditor_verdict_missing')
    expect(records('plan_frozen')).toEqual([])
  })

  it('looks for the pm under the task the code start continues', async () => {
    put('plan_master.md', '# Plan master\n| Status | in-progress |\n')
    put('progress_master.md', '# progress\n')
    put('spec_task-s.md', '# Spec S\n')
    put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'task-s', verification: { spec_ref: 'feat', spec_tier: 'complex', plan_slug: 'master', started_at: '2026-12-22T09:00:00.000Z', completed_at: '2026-12-22T09:30:00.000Z' } }))
    approved('pm', readPlanArtifact(root, 'master', 'task-s')!.hash, {}, 'task-s')
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'task-s', spec_tier: 'standard', plan_slug: 'master' }, { auditorDeps: { home, now: NOW } })
    expect(out.status, 'mutation: the pm looked up under the spec_ref').toBe('started')
  })

  it('refuses the code start on a rejected plan', async () => {
    verifiedState()
    rejected('pm', readPlanArtifact(root, 'master', 'feat')!.hash)
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'master' }, { auditorDeps: { home, now: NOW } })
    expect(out.status === 'auditor_gate_rejected' ? out.reject_kind : out.status, 'mutation: a rejected plan coded').toBe('auditor_rejected')
  })
})

describe('the REVIEW needs the reviewer and the qa of the code it started from', () => {
  it('records the change the REVIEW starts from', async () => {
    frozen()
    put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat' }))
    put('docs/a.md', 'text\n')
    const out = await phaseReviewStartHandler({ project_root: root, spec_ref: 'feat' }, { auditorDeps: deps() })
    expect(out.status).toBe('started')
    expect(records('review_started'), 'mutation: the REVIEW start records no change').toMatchObject([{ change_hash: changeNow() }])
    expect(out.hints.some((h) => h.startsWith('Auditor: this REVIEW starts from'))).toBe(true)
  })

  it('asks for the qa of the start and the reviewer of the change as it is now', () => {
    frozen()
    phase('review')
    put('docs/a.md', 'text\n')
    expect(phaseLock(root, deps())?.reason, 'mutation: a REVIEW with no recorded start accepted').toContain('start the REVIEW again')
    const start = changeNow()
    rec('review_started', { change_hash: start })
    approved('qa', 'f'.repeat(64))
    expect(phaseLock(root, deps())?.reason, 'mutation: a qa of other code counted for the REVIEW').toContain('The code changed after the T')
    approved('qa', start)
    expect(phaseLock(root, deps())?.reason, 'mutation: the reviewer not asked').toContain('The reviewer role has no verdict')
    approved('reviewer', changeNow())
    expect(phaseLock(root, deps())).toBeNull()
  })

  it('does not count a REVIEW start of an earlier code phase', () => {
    frozen()
    phase('review')
    put('docs/a.md', 'text\n')
    const start = changeNow()
    rec('review_started', { change_hash: start })
    approved('qa', start)
    approved('reviewer', start)
    frozen()
    expect(phaseLock(root, deps())?.reason, 'mutation: a REVIEW start before the last code start counted').toContain('start the REVIEW again')
  })

  it('holds a rejected qa of the start, and sends the agent back to the T', () => {
    frozen()
    phase('review')
    put('docs/a.md', 'text\n')
    const start = changeNow()
    rec('review_started', { change_hash: start })
    rejected('qa', start)
    const lock = phaseLock(root, deps())
    expect(lock?.reject_kind, 'mutation: a rejected qa let through at the REVIEW').toBe('auditor_rejected')
    expect(lock?.reason, 'mutation: the agent told to release the reviewer for a qa rejection').toContain('discard the REVIEW (rsct_phase_abandon), run the T again')
  })

  it('refuses the REVIEW after its mechanical checks and before any dialog', async () => {
    frozen()
    phase('review')
    put('docs/a.md', 'text\n')
    const start = changeNow()
    rec('review_started', { change_hash: start })
    approved('qa', start)
    const out = await phaseReviewCompleteHandler({ project_root: root, spec_ref: 'feat', dev_approval: approval('review_complete:spec_ref=feat') }, { now: NOW, promptFn: answer('yes'), auditorDeps: deps() })
    expect(out.reject_kind, 'mutation: the REVIEW closes with no reviewer').toBe('auditor_verdict_missing')
    expect(out.reason).toContain('The reviewer role has no verdict')
    expect(dialogs).toEqual([])
  })

  it('reports a comment left in a touched file before the lock', async () => {
    frozen()
    phase('review')
    put('src/a.ts', '// left behind\nexport const a = 1\n')
    const out = await phaseReviewCompleteHandler({ project_root: root, spec_ref: 'feat', dev_approval: approval('review_complete:spec_ref=feat') }, { now: NOW, promptFn: answer('yes'), auditorDeps: deps() })
    expect(out.status).toBe('rejected')
    expect(out.reject_kind, 'mutation: the lock runs before the comment sweep').not.toMatch(/^auditor_/)
  })
})

describe('state changed by hand', () => {
  it('sets the records aside when a line was not signed, keeping what imposes and dropping what lets through', () => {
    frozen()
    approved('qa', 'a'.repeat(64))
    rejected('reviewer', 'b'.repeat(64))
    rec('fallback', { role: 'qa', artifact_hash: 'c'.repeat(64), from_level: 1, to_level: 2, cause: 'quota' })
    const file = join(auditorStateDir(root)!, 'records.jsonl')
    const foreign = JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8').split('\n')[1]!) as Record<string, unknown>, project: 'f'.repeat(64) })
    appendFileSync(file, `${foreign}\n`)
    const before = readFileSync(file, 'utf8')
    appendFileSync(file, `${JSON.stringify({ v: 1, type: 'verdict', at: NOW.toISOString(), project: projectIdentity(root)!, secret_id: records()[0]!.secret_id, spec_slug: 'feat', role: 'qa', artifact_hash: 'd'.repeat(64), decision: 'approve', sig: '0'.repeat(64) })}\n`)
    const state = loadAuditorState(root, { home, now: NOW })
    const types = state.records.map((r) => `${r.type}:${String(r.decision ?? '')}`)
    expect(types, 'mutation: an approval kept after the file was tampered').not.toContain('verdict:approve')
    expect(types, 'mutation: a fall kept after the file was tampered').not.toContain('fallback:')
    expect(types, 'mutation: the frozen plan dropped with the tampered file').toContain('plan_frozen:')
    expect(types, 'mutation: a rejection dropped with the tampered file').toContain('verdict:reject')
    expect(types).toContain('tampered:')
    expect(readFileSync(file, 'utf8').split('\n'), 'mutation: a line of another repository dropped when the file was set aside').toContain(foreign)
    const aside = readdirSync(auditorStateDir(root)!).find((n) => n.startsWith('records.jsonl.tampered-'))
    expect(aside, 'mutation: the tampered file not set aside').toBeDefined()
    expect(readFileSync(join(auditorStateDir(root)!, aside!), 'utf8').startsWith(before), 'mutation: the set-aside file rewritten').toBe(true)
    expect(readAuditorNotices(projectIdentity(root)!, home)).toMatchObject([{ kind: 'tampered', cause: 'signature' }])
    expect(loadAuditorState(root, { home, now: NOW }).records.length, 'mutation: the new file set aside again').toBe(state.records.length)
  })

  it('sets aside a records file that is a folder', () => {
    mkdirSync(join(auditorStateDir(root)!, 'records.jsonl'), { recursive: true })
    const state = loadAuditorState(root, { home, now: NOW })
    expect(state.unreadable).toBeNull()
    expect(state.records.map((r) => r.type), 'mutation: a folder in place of the records left there').toEqual(['tampered'])
  })

  it('leaves a cut last line and the lines of another repository alone', () => {
    approved('qa', 'a'.repeat(64))
    const file = join(auditorStateDir(root)!, 'records.jsonl')
    const other = JSON.parse(readFileSync(file, 'utf8').trim()) as Record<string, unknown>
    appendFileSync(file, `${JSON.stringify({ ...other, project: 'f'.repeat(64) })}\n{"v":1,"type":"verd`)
    const state = loadAuditorState(root, { home, now: NOW })
    expect(state.records.map((r) => r.type), 'mutation: a cut line or a foreign line taken as tampering').toEqual(['verdict'])
    expect(readdirSync(auditorStateDir(root)!).some((n) => n.includes('tampered'))).toBe(false)
  })

  it('drops a cut last line at the next write instead of calling it tampering', () => {
    approved('qa', 'a'.repeat(64))
    const file = join(auditorStateDir(root)!, 'records.jsonl')
    appendFileSync(file, '{"v":1,"type":"verd')
    approved('qa', 'b'.repeat(64))
    expect(readFileSync(file, 'utf8'), 'mutation: the cut line kept in the middle').not.toContain('"type":"verd\n')
    const state = loadAuditorState(root, { home, now: NOW })
    expect(state.records.map((r) => r.artifact_hash), 'mutation: a cut line set the records aside after the next write').toEqual(['a'.repeat(64), 'b'.repeat(64)])
    expect(readdirSync(auditorStateDir(root)!).some((n) => n.includes('tampered'))).toBe(false)
  })

  it('keeps a signed record of a type this version does not know, and sets aside one not signed', () => {
    approved('qa', 'a'.repeat(64))
    rec('later_kind' as AuditorRecordType, { note: 'written by a later version' })
    const state = loadAuditorState(root, { home, now: NOW })
    expect(state.records.map((r) => r.type), 'mutation: a signed record of a later version taken as tampering').toEqual(['verdict'])
    expect(readdirSync(auditorStateDir(root)!).some((n) => n.includes('tampered'))).toBe(false)
    const file = join(auditorStateDir(root)!, 'records.jsonl')
    const line = JSON.parse(readFileSync(file, 'utf8').trim().split('\n')[1]!) as Record<string, unknown>
    appendFileSync(file, `${JSON.stringify({ ...line, note: 'changed' })}\n`)
    expect(loadAuditorState(root, { home, now: NOW }).records.map((r) => r.type), 'mutation: an unknown type skips the signature check').toEqual(['tampered'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('waits on a frozen copy it cannot read, and on one it cannot move, without calling either tampering', () => {
    const hash = frozen()
    phase('test')
    const plans = join(auditorStateDir(root)!, 'plans')
    const copy = join(plans, `${hash}.json`)
    chmodSync(copy, 0o000)
    try {
      const lock = phaseLock(root, deps())
      expect(lock?.reason, 'mutation: an unreadable copy taken as changed').toContain('could not be read')
      expect(existsSync(copy), 'mutation: an unreadable copy set aside').toBe(true)
    } finally {
      chmodSync(copy, 0o644)
    }
    writeFileSync(copy, readFileSync(copy, 'utf8').replace('UTC', 'local'), 'utf8')
    chmodSync(plans, 0o555)
    try {
      expect(phaseLock(root, deps())?.reason, 'mutation: a copy that could not be moved said to be set aside').toContain('could not be set aside')
    } finally {
      chmodSync(plans, 0o755)
    }
    expect(records('tampered'), 'mutation: tampering recorded with nothing set aside').toEqual([])
    expect(readAuditorNotices(projectIdentity(root)!, home)).toEqual([])
  })

  it('holds a rejection kept by another secret without writing it back', () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    const hash = changeNow()
    anchorRejection(projectIdentity(root)!, { v: 1, type: 'verdict', at: NOW.toISOString(), project: projectIdentity(root)!, secret_id: '0'.repeat(16), spec_slug: 'feat', role: 'qa', decision: 'reject', artifact_hash: hash, findings: [BLOCK], sig: 'e'.repeat(64) }, home)
    approved('qa', hash)
    expect(phaseLock(root, deps())?.reject_kind, 'mutation: a rejection of another secret ignored').toBe('auditor_rejected')
    expect(records('verdict').filter((r) => r.decision === 'reject'), 'mutation: a rejection of another secret written back').toEqual([])
  })
})

describe('the release', () => {
  function rejectedT(findings: unknown[] = [BLOCK]): AuditorRecord {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    return rejected('qa', changeNow(), findings)
  }

  it('shows the blocks first and the reason as the agent\'s, and records the release on Yes', async () => {
    const no = rejectedT()
    const out = await auditorReleaseHandler({ project_root: root, reason: 'the developer accepts local time for this prototype' }, deps({ promptFn: answer('yes') }))
    expect(out).toMatchObject({ status: 'released', role: 'qa' })
    const message = dialogs[0]!.message
    expect(message.indexOf('Local time'), 'mutation: the blocks not shown').toBeGreaterThan(-1)
    expect(message.indexOf('Local time')).toBeLessThan(message.indexOf("Agent's reason for the release"))
    expect(message, 'mutation: the reason not labelled as the agent\'s').toContain('Agent\'s reason for the release: "the developer accepts local time for this prototype"')
    expect(records('released'), 'mutation: the release not recorded').toMatchObject([{ role: 'qa', verdict_sig: no.sig, reason_by: 'agent', findings: ['Local time'] }])
    expect(phaseLock(root, deps()), 'mutation: a released rejection still holds').toBeNull()
    expect(await auditorReleaseHandler({ project_root: root, reason: 'again' }, deps({ promptFn: answer('yes') }))).toMatchObject({ status: 'already_released' })
  })

  it('says when the rejection came from the auditor subagent', async () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    rec('verdict', { role: 'qa', level: 2, mode: 'subagent', provider: 'subagent', model: null, decision: 'reject', artifact_hash: changeNow(), findings: [BLOCK] })
    await auditorReleaseHandler({ project_root: root, reason: 'the developer accepts it' }, deps({ promptFn: answer('no') }))
    expect(dialogs[0]!.message, 'mutation: the developer not told the subagent rejected').toContain('The auditor subagent (the same model as the agent, in its own context) rejected the qa step')
  })

  it('keeps the rejection on No and with no dialog', async () => {
    rejectedT()
    expect(await auditorReleaseHandler({ project_root: root, reason: 'why not' }, deps({ promptFn: answer('no') }))).toMatchObject({ status: 'declined' })
    expect(await auditorReleaseHandler({ project_root: root, reason: 'why not' }, deps({ promptFn: answer('no-channel') })), 'mutation: a release with no dialog').toMatchObject({ status: 'no_channel' })
    expect(records('released')).toEqual([])
  })

  it('has nothing to release when the role is not rejected', async () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    expect(await auditorReleaseHandler({ project_root: root, reason: 'x' }, deps({ promptFn: answer('yes') })), 'mutation: a dialog for a missing verdict').toMatchObject({ status: 'nothing_to_release' })
    expect(dialogs).toEqual([])
  })

  it('refuses a reason over 1,000 characters', async () => {
    rejectedT()
    await expect(auditorReleaseHandler({ project_root: root, reason: 'x'.repeat(1001) }, deps({ promptFn: answer('yes') })), 'mutation: no cap on the reason').rejects.toThrow()
    expect(dialogs).toEqual([])
  })

  it('cuts many long blocks to the dialog limit, the reason kept at the end', async () => {
    rejectedT(Array.from({ length: 200 }, (_, i) => ({ ...BLOCK, title: `Block ${i}`, detail: 'd'.repeat(900) })))
    await auditorReleaseHandler({ project_root: root, reason: 'r'.repeat(1000) }, deps({ promptFn: answer('no') }))
    const message = dialogs[0]!.message
    expect(message.length, 'mutation: the dialog over its limit').toBeLessThanOrEqual(DIALOG_TEXT_LIMIT)
    expect(message).toContain('more block(s)')
    expect(message.endsWith(`Agent's reason for the release: "${'r'.repeat(1000)}"`), 'mutation: the reason cut or pushed out by the blocks').toBe(true)
  })
})

describe('the plan token needs proof', () => {
  function manifestText(): string {
    const out = changeManifest(root, null)
    if (!out.ok) throw new Error(out.reason)
    return out.entries.map((e) => `${e.status}\0${e.path}\0${e.blob}`).join('\0')
  }

  function manifestOf(): string {
    const text = manifestText()
    const hash = createHash('sha256').update(text, 'utf8').digest('hex')
    mkdirSync(join(auditorStateDir(root)!, 'manifests'), { recursive: true })
    writeFileSync(join(auditorStateDir(root)!, 'manifests', hash), text, 'utf8')
    return hash
  }

  function task(): void {
    frozen()
    phase('review')
  }

  it('covers only files whose exact bytes the reviewer approved', () => {
    task()
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    expect(tokenProof(root, null, deps()).ok, 'mutation: a commit with no verdict covered').toBe(false)
    const manifest = manifestOf()
    approved('reviewer', 'a'.repeat(64), { manifest })
    expect(tokenProof(root, null, deps())).toEqual({ ok: true })
    put('src/a.ts', 'export const a = 2\n')
    git('add', 'src/a.ts')
    const after = tokenProof(root, null, deps())
    expect(after.ok, 'mutation: a file changed after the verdict covered').toBe(false)
    if (!after.ok) expect(after.reason).toContain('src/a.ts')
  })

  it('takes a release, never the agent\'s own review, a rejected change or a manifest that does not match its name', () => {
    task()
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    const manifest = manifestOf()
    approved('reviewer', 'f'.repeat(64), { manifest, level: 3 })
    expect(tokenProof(root, null, deps()).ok, 'mutation: a verdict of the agent\'s own level taken as proof').toBe(false)
    approved('reviewer', 'b'.repeat(64), { manifest })
    anchorRejection(projectIdentity(root)!, { type: 'verdict', spec_slug: 'feat', role: 'reviewer', decision: 'reject', artifact_hash: 'b'.repeat(64), sig: 'c'.repeat(64), at: NOW.toISOString() }, home)
    expect(tokenProof(root, null, deps()).ok, 'mutation: an approval of a rejected change taken as proof').toBe(false)
    rec('released', { role: 'reviewer', artifact_hash: 'd'.repeat(64), verdict_sig: 'e'.repeat(64), manifest })
    expect(tokenProof(root, null, deps())).toEqual({ ok: true })
    put('src/a.ts', 'export const a = 9\n')
    git('add', 'src/a.ts')
    writeFileSync(join(auditorStateDir(root)!, 'manifests', manifest), manifestText(), 'utf8')
    expect(tokenProof(root, null, deps()).ok, 'mutation: a manifest that does not match its name trusted').toBe(false)
  })

  it('takes no verdict of another task, of an earlier code start, or of a task where the agent did a role itself', () => {
    task()
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    const manifest = manifestOf()
    approved('reviewer', 'a'.repeat(64), { manifest }, 'other')
    expect(tokenProof(root, null, deps()).ok, 'mutation: a verdict of another task taken as proof').toBe(false)
    approved('reviewer', 'a'.repeat(64), { manifest })
    expect(tokenProof(root, null, deps()).ok).toBe(true)
    frozen()
    expect(tokenProof(root, null, deps()).ok, 'mutation: a verdict before the last code start taken as proof').toBe(false)
    approved('reviewer', 'a'.repeat(64), { manifest })
    rec('self_review', { role: 'qa', artifact_hash: 'b'.repeat(64) })
    const own = tokenProof(root, null, deps())
    expect(own.ok, 'mutation: a commit covered after the agent did the qa itself').toBe(false)
    if (!own.ok) expect(own.reason).toContain('done by the agent itself')
  })

  it('refuses a REVIEW that passed on the agent\'s own qa recorded before a new code start', () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    const hash = changeNow()
    rec('fallback', { role: 'qa', artifact_hash: hash, from_level: 1, to_level: 2, cause: 'quota' })
    rec('fallback', { role: 'qa', artifact_hash: hash, from_level: 2, to_level: 3, cause: 'hooks_missing' })
    rec('self_review', { role: 'qa', artifact_hash: hash })
    frozen()
    expect(changeNow()).toBe(hash)
    phase('review')
    rec('review_started', { change_hash: hash })
    put('src/a.ts', 'export const a = 2\n')
    git('add', 'src/a.ts')
    approved('reviewer', changeNow(), { manifest: manifestOf() })
    expect(phaseLock(root, deps())).toBeNull()
    const proof = tokenProof(root, null, deps())
    expect(proof.ok, 'mutation: a new code start hid the agent\'s own qa from the token').toBe(false)
    if (!proof.ok) expect(proof.reason).toContain('done by the agent itself')
  })

  it('refuses a reviewer verdict on bytes whose only qa was the agent\'s own, even when the REVIEW started elsewhere', () => {
    frozen()
    phase('review')
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    const own = changeNow()
    rec('fallback', { role: 'qa', artifact_hash: own, from_level: 1, to_level: 2, cause: 'quota' })
    rec('fallback', { role: 'qa', artifact_hash: own, from_level: 2, to_level: 3, cause: 'hooks_missing' })
    rec('self_review', { role: 'qa', artifact_hash: own })
    frozen()
    put('src/a.ts', 'export const a = 2\n')
    const tested = changeNow()
    approved('qa', tested)
    rec('review_started', { change_hash: tested })
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    approved('reviewer', own, { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()).ok, 'mutation: the reviewer\'s bytes covered on the agent\'s own qa').toBe(false)
  })

  it('covers a commit after a REVIEW whose qa was a verdict, or a rejection the developer released', () => {
    frozen()
    phase('review')
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    const hash = changeNow()
    approved('qa', hash)
    rec('review_started', { change_hash: hash })
    approved('reviewer', hash, { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()), 'mutation: a commit refused after a REVIEW on a qa verdict').toEqual({ ok: true })
    put('src/a.ts', 'export const a = 3\n')
    git('add', 'src/a.ts')
    const next = changeNow()
    const no = rejected('qa', next)
    rec('released', { role: 'qa', artifact_hash: next, verdict_sig: no.sig, reason: 'kept', reason_by: 'agent' })
    rec('review_started', { change_hash: next })
    approved('reviewer', next, { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()), 'mutation: a commit refused after a REVIEW on a released qa').toEqual({ ok: true })
  })

  it('does not let a rejection kept for another task void a verdict of this one', () => {
    task()
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    approved('reviewer', 'b'.repeat(64), { manifest: manifestOf() })
    anchorRejection(projectIdentity(root)!, { type: 'verdict', spec_slug: 'other', role: 'reviewer', decision: 'reject', artifact_hash: 'b'.repeat(64), sig: 'c'.repeat(64), at: NOW.toISOString() }, home)
    expect(tokenProof(root, null, deps()), 'mutation: a kept rejection of another task voided this task\'s verdict').toEqual({ ok: true })
  })

  it('asks for a task with a frozen plan', () => {
    put('src/a.ts', 'export const a = 1\n')
    git('add', 'src/a.ts')
    approved('reviewer', 'a'.repeat(64), { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()).ok, 'mutation: proof with no task recorded').toBe(false)
    phase('review')
    expect(tokenProof(root, null, deps()).ok, 'mutation: proof with no frozen plan').toBe(false)
  })

  it('never covers a submodule pointer or a file mode, which the manifests do not record', () => {
    task()
    git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/lib`)
    const pointer = tokenProof(root, null, deps())
    expect(pointer.ok, 'mutation: a submodule pointer covered with no verdict').toBe(false)
    if (!pointer.ok) expect(pointer.reason).toContain('vendor/lib')
    git('rm', '-q', '--cached', 'vendor/lib')
    put('README.md', '# app v2\n')
    git('add', 'README.md')
    approved('reviewer', 'a'.repeat(64), { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()).ok).toBe(true)
    git('update-index', '--chmod=+x', 'README.md')
    expect(tokenProof(root, null, deps()).ok, 'mutation: a mode change covered').toBe(false)
    git('update-index', '--chmod=-x', 'README.md')
    put('run.sh', 'echo hi\n')
    git('add', 'run.sh')
    approved('reviewer', 'a'.repeat(64), { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()).ok).toBe(true)
    git('update-index', '--chmod=+x', 'run.sh')
    expect(tokenProof(root, null, deps()).ok, 'mutation: a new executable file covered').toBe(false)
  })

  it('covers a deleted file by its blob at HEAD, and asks nothing with the auditor off', () => {
    task()
    git('rm', '-q', 'README.md')
    expect(tokenProof(root, null, deps()).ok).toBe(false)
    approved('reviewer', 'a'.repeat(64), { manifest: manifestOf() })
    expect(tokenProof(root, null, deps()), 'mutation: a deleted file matched by the wrong blob').toEqual({ ok: true })
    switchedOff()
    rmSync(join(auditorStateDir(root)!), { recursive: true, force: true })
    expect(tokenProof(root, null, deps()), 'mutation: the proof asked with the auditor off').toEqual({ ok: true })
  })

  it('refuses the batch token in the commit, without spending an action', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    put('notes.txt', 'x\n')
    git('add', 'notes.txt')
    const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString()
    const token: PlanAuthorizationBlock = { plan_slug: 'p', branch: 'feat/x', covers: ['commit'], authorized_at: at(-1), expires_at: at(60), max_actions: 5, actions_used: 0, approval_ref: { action_scope: 'plan_authorize:p', timestamp: at(-1) } }
    put('plan_p.md', '# Plan\n\n| Status | in progress |\n\n## Phases & parallelization\n\n| Phase | Goal | File group (scope_globs) | Group | Depends on |\n|---|---|---|---|---|\n| 1 | m | src/** | A | — |\n')
    frozen()
    put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', plan_authorization: token }))
    recordMint(root, token)
    const refused = await requestCommitHandler({ project_root: root, message: 'chore: notes' }, { auditorDeps: deps() })
    expect(refused.reject_kind, 'mutation: the commit does not ask for proof').toBe('auditor_unreviewed')
    const kept = (JSON.parse(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8')) as { plan_authorization: PlanAuthorizationBlock }).plan_authorization
    expect(kept.actions_used, 'mutation: the refusal spends an action').toBe(0)
    approved('reviewer', 'a'.repeat(64), { manifest: manifestOf() })
    expect((await requestCommitHandler({ project_root: root, message: 'chore: notes' }, { auditorDeps: deps() })).status).toBe('committed')
  })
})

describe('what the developer sees', () => {
  function notice(cause: string): void {
    addAuditorNotice(projectIdentity(root)!, { at: NOW.toISOString(), spec_slug: 'feat', role: 'qa', artifact_hash: 'a'.repeat(64), cause, model: 'm', level: 3 }, home)
  }

  it('lists the notices only with the auditor on', () => {
    notice('quota')
    expect(pendingNotices(root, deps()).text, 'mutation: the notice not listed').toContain("qa of 'feat': the auditor (m) and the auditor subagent failed (quota); the agent did the role itself, without guarantee")
    switchedOff()
    expect(pendingNotices(root, deps()), 'mutation: notices listed with the auditor off').toEqual({ text: '', shown: [] })
  })

  it('shows them in the T dialog and clears them once the dialog was answered', async () => {
    frozen()
    phase('test')
    put('src/a.ts', 'export const a = 1\n')
    approved('qa', changeNow())
    notice('quota')
    const failed = await phaseTestCompleteHandler({ project_root: root, spec_ref: 'feat', dev_approval: approval('test_complete:spec_ref=feat') }, { promptFn: async (o) => { dialogs.push(o); return { response: 'failed', channel: 'linux-zenity' } }, now: NOW, auditorDeps: deps() })
    expect(failed.status).toBe('rejected')
    expect(readAuditorNotices(projectIdentity(root)!, home), 'mutation: notices cleared when no dialog was answered').toHaveLength(1)
    const out = await phaseTestCompleteHandler({ project_root: root, spec_ref: 'feat', dev_approval: approval('test_complete:spec_ref=feat') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.status).toBe('completed')
    expect(dialogs.at(-1)!.message, 'mutation: the notice not in the dialog').toContain('Auditor, not shown before:')
    expect(readAuditorNotices(projectIdentity(root)!, home), 'mutation: notices kept after the dialog').toEqual([])
    expect(records('shown'), 'mutation: the shown notices not recorded').toHaveLength(1)
  })

  it('clears only the notices it showed', () => {
    for (let i = 0; i < 12; i += 1) notice(`cause-${i}`)
    const pending = pendingNotices(root, deps())
    expect(pending.shown).toHaveLength(10)
    expect(pending.text).toContain('and 2 more')
    markNoticesShown(root, pending.shown, deps())
    expect(readAuditorNotices(projectIdentity(root)!, home).map((n) => n.cause), 'mutation: notices cleared that were never shown').toEqual(['cause-10', 'cause-11'])
  })

  it('asks the agent in run alone to run the reviewer before it stops, only with the auditor on', () => {
    expect(stopPointHint(true), 'mutation: the stop hint forgets the reviewer').toContain('rsct_auditor_run done for the reviewer role')
    expect(stopPointHint(false), 'mutation: the stop hint changed with the auditor off').toBe('Run alone: when the review work is done, STOP and tell the developer. Do not call rsct_phase_review_complete before the developer says they are back — its dialogs block every RSCT tool until they are answered, and it first asks for each phase closed on its own.')
  })
})

describe('while git cannot confirm the repository', () => {
  function gitRefuses(): void {
    clearAnchorCache()
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  }

  it('reads the auditor records as unreadable, with git words, and writes no record, plan, notice or rejection', () => {
    expect(appendAuditorRecord(root, 'plan_frozen', 'feat', { plan_hash: 'x', tier: 'complex' }, { home, now: NOW }).ok).toBe(true)
    const rejection = rejected('qa', 'b'.repeat(64))
    const ledger = join(auditorStateDir(root)!, 'records.jsonl')
    const before = readFileSync(ledger)
    gitRefuses()
    expect(auditorStateDir(root), 'mutation: the state folder falls back to the project folder while git fails').toBeNull()
    expect(projectIdentity(root), 'mutation: the identity falls back to the folder while git fails').toBeNull()
    expect(readAuditorRecords(root, { home, now: NOW }).unreadable).toMatch(/dubious ownership/)
    expect(loadAuditorState(root, { home, now: NOW }).unreadable).toMatch(/dubious ownership/)
    expect(appendAuditorRecord(root, 'verdict', 'feat', { decision: 'approve' }, { home, now: NOW })).toMatchObject({ ok: false })
    expect(freezePlan(root, { planSlug: null, specSlug: 'feat', tier: 'complex' }, { home, now: NOW })).toMatchObject({ ok: false })
    expect(addAuditorNotice(projectIdentity(root), { at: NOW.toISOString(), spec_slug: 'feat', role: 'qa', artifact_hash: 'a'.repeat(64), cause: 'x', model: 'm', level: 3 }, home), 'mutation: a notice kept under no repository').toMatchObject({ ok: false })
    expect(anchorRejection(projectIdentity(root), rejection, home), 'mutation: a rejection kept under no repository').toMatchObject({ ok: false })
    expect(readFileSync(ledger).equals(before), 'mutation: a record written while git fails').toBe(true)
    expect(existsSync(join(auditorDir(home), 'notices.json'))).toBe(false)
    expect(existsSync(join(auditorDir(home), 'rejections.json'))).toBe(false)
  })

  it('lists, reads and removes no code and no marker', () => {
    const sha = 'a'.repeat(64)
    const code = join(pendingDir(root)!, `${sha}.json`)
    const marker = join(waitingDir(root), sha)
    mkdirSync(dirname(code), { recursive: true })
    writeFileSync(code, '{}')
    mkdirSync(dirname(marker), { recursive: true })
    writeFileSync(marker, '{}')
    gitRefuses()
    expect(pendingNames(root), 'mutation: the codes listed at the project folder while git fails').toBeNull()
    expect(readPending(root, sha).state).toBe('unreadable')
    removePending(root, sha)
    sweepPending(root, [], NOW)
    expect(existsSync(code) && existsSync(marker), 'mutation: a code or its marker removed while git fails').toBe(true)
  })

  it('tells the dialog the notices cannot be read, without git words, and the context that they are not known', () => {
    addAuditorNotice(projectIdentity(root)!, { at: NOW.toISOString(), spec_slug: 'feat', role: 'qa', artifact_hash: 'a'.repeat(64), cause: 'quota', model: 'm', level: 3 }, home)
    gitRefuses()
    expect(pendingNotices(root, deps()), 'mutation: the notices read as none while git fails, or git words put in the dialog').toEqual({ text: 'Auditor: the notices of this repository cannot be read while git cannot confirm the repository.', shown: [] })
    const context = auditorContext(root, home)
    expect(context.block?.level_changes_total, 'mutation: the notices counted as none while git fails').toBeNull()
    expect(context.hints.some((h) => h.startsWith('The auditor notices of this repository are not known:') && h.includes('dubious ownership'))).toBe(true)
  })
})
