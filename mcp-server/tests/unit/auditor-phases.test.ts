import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { planArtifactHash, readPlanArtifact } from '../../src/lib/auditor-hash.js'
import { appendAuditorRecord, readAuditorRecords } from '../../src/lib/auditor-records.js'
import { writeAuditorConfig } from '../../src/lib/auditor-store.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { auditorContext, loadContextHandler } from '../../src/tools/load-context.js'
import { phaseCodeStartHandler } from '../../src/tools/phase-code-start.js'
import { phaseVerificationCompleteHandler } from '../../src/tools/phase-verification-complete.js'
import { phaseVerificationStartHandler } from '../../src/tools/phase-verification-start.js'
import { OPENAI_CONFIG } from './auditor-fixture.js'

const NOW = new Date('2026-12-22T10:00:00.000Z')

let base: string
let root: string
let home: string

function put(rel: string, text: string): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function settings(auditor?: unknown): void {
  put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, ...(auditor !== undefined && { auditor }) }))
}

function state(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8')) as Record<string, unknown>
}

function verified(planSlug: string | null): void {
  put(
    '.rsct/phase-state.json',
    JSON.stringify({
      spec_slug: 'feat',
      verification: { spec_ref: 'feat', spec_tier: 'complex', ...(planSlug !== null && { plan_slug: planSlug }), started_at: '2026-12-22T09:00:00.000Z', completed_at: '2026-12-22T09:30:00.000Z' },
    }),
  )
  for (const slug of ['master', 'other']) {
    put(`plan_${slug}.md`, `# Plan ${slug}\n| Status | in-progress |\n`)
    put(`progress_${slug}.md`, '# progress\n')
  }
  put('spec_feat.md', '# Spec\n')
}

const yes = async (_o: DialogOptions): Promise<DialogResult> => ({ response: 'yes', channel: 'windows' })

function approvePm(specSlug: string, planSlug: string | null): void {
  const hash = readPlanArtifact(root, planSlug, specSlug)?.hash ?? planArtifactHash(null, null)
  const out = appendAuditorRecord(root, 'verdict', specSlug, { role: 'pm', level: 1, decision: 'approve', artifact_hash: hash, findings: [] }, { home, now: NOW })
  expect(out.ok).toBe(true)
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-phases-')))
  root = join(base, 'proj')
  home = join(base, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

describe('the V carries the master plan', () => {
  it('records plan_slug at the start and keeps it when the V completes', async () => {
    settings({ enabled: true })
    execFileSync('git', ['init', '-q'], { cwd: root })
    await phaseVerificationStartHandler({ project_root: root, spec_ref: 'feat', spec_tier: 'complex', plan_slug: 'master' })
    expect((state().verification as Record<string, unknown>).plan_slug).toBe('master')
    put('plan_master.md', '# Plan master\n')
    put('spec_feat.md', '# Spec\n')
    approvePm('feat', 'master')
    const done = await phaseVerificationCompleteHandler(
      { project_root: root, spec_ref: 'feat', findings_run_id: (state().verification as Record<string, string>).findings_run_id, findings_actions: [], dev_approval: { timestamp: '2026-12-22T09:59:50.000Z', action_scope: 'verification_complete:feat', reason: 'V reviewed with the developer' } },
      { promptFn: yes, now: NOW, auditorDeps: { home, now: () => NOW } },
    )
    expect(done.status, String(done.reason)).toBe("completed")
    expect((state().verification as Record<string, unknown>).plan_slug, 'mutation: the completed block drops plan_slug').toBe('master')
  })
})

describe('the code start with the auditor on', () => {
  it('refuses a master plan other than the one the V checked, and writes nothing', async () => {
    settings({ enabled: true })
    verified('master')
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'other' }, { auditorDeps: { home, now: NOW } })
    expect(out.status, 'mutation: the plan of the V not compared').toBe('auditor_gate_rejected')
    if (out.status !== 'auditor_gate_rejected') return
    expect(out.reject_kind).toBe('auditor_plan_changed')
    expect(out.reason).toContain("pass plan_slug 'master'")
    expect(state().phase).toBeUndefined()
    expect(existsSync(join(root, '.rsct', 'auditor'))).toBe(false)
  })

  it('refuses before the dialog of an override, which is never shown', async () => {
    settings({ enabled: true })
    verified('master')
    const shown: DialogOptions[] = []
    const out = await phaseCodeStartHandler(
      { project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'other', override_plan_tracking: true, dev_approval: { timestamp: '2026-12-22T09:59:50.000Z', action_scope: 'code_start:bypass', reason: 'dev chose to bypass the phase for this task' } },
      { promptFn: async (o) => { shown.push(o); return { response: 'yes', channel: 'windows' } }, now: NOW, auditorDeps: { home, now: NOW } },
    )
    expect(out.status).toBe('auditor_gate_rejected')
    expect(shown, 'mutation: the auditor gate after the override dialog').toEqual([])
  })

  it('freezes the plan with the higher tier of the V and the code start', async () => {
    settings({ enabled: true })
    verified('master')
    approvePm('feat', 'master')
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'master' }, { auditorDeps: { home, now: NOW } })
    expect(out.status).toBe('started')
    if (out.status !== 'started') return
    expect(out.hints.some((h) => h.startsWith('Auditor: this task\'s plan is frozen'))).toBe(true)
    const records = readAuditorRecords(root, { home, now: NOW }).records.filter((r) => r.type === 'plan_frozen')
    expect(records, 'mutation: the plan not frozen at the code start').toHaveLength(1)
    expect(records[0]).toMatchObject({ type: 'plan_frozen', spec_slug: 'feat', plan_slug: 'master', folder: '.', tier: 'complex', files: { plan: 'plan_master.md', spec: 'spec_feat.md' } })
  })

  it('does not hold the code start to the master plan of a V of another task', async () => {
    settings({ enabled: true })
    verified('master')
    put('.rsct/phase-state.json', JSON.stringify({ verification: { spec_ref: 'other-task', spec_tier: 'standard', plan_slug: 'other', completed_at: '2026-12-22T09:30:00.000Z' } }))
    put('.rsct/audit.log', `${JSON.stringify({ ts: '2026-12-22T09:00:00.000Z', event: 'classify.verdict', tool: 'rsct_classify_task', tier: 'small' })}\n`)
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_tier: 'small' }, { auditorDeps: { home, now: NOW } })
    expect(out.status, 'mutation: the V of another task compared').toBe('started')
    expect(readAuditorRecords(root, { home, now: NOW }).records[0]).toMatchObject({ tier: 'small', plan_slug: null })
  })
})

describe('the plan the auditor cannot find', () => {
  it('warns at a tier with a plan when no plan or spec file is there', async () => {
    settings({ enabled: true })
    put('.rsct/phase-state.json', JSON.stringify({ verification: { spec_ref: 'ghost', spec_tier: 'standard', completed_at: '2026-12-22T09:30:00.000Z' } }))
    approvePm('ghost', null)
    const out = await phaseCodeStartHandler(
      { project_root: root, spec_ref: 'ghost', spec_tier: 'standard', override_plan_tracking: true, dev_approval: { timestamp: '2026-12-22T09:59:50.000Z', action_scope: 'code_start:bypass', reason: 'dev chose to bypass the phase for this task' } },
      { promptFn: yes, now: NOW, auditorDeps: { home, now: NOW } },
    )
    expect(out.status).toBe('started')
    if (out.status !== 'started') return
    expect(out.hints.some((h) => h.startsWith('⚠ Auditor: no plan or spec file was found')), 'mutation: a missing plan reported as frozen').toBe(true)
  })
})

describe('the code start with the auditor off is the same as before', () => {
  it('does not record the master plan at the V', async () => {
    settings()
    await phaseVerificationStartHandler({ project_root: root, spec_ref: 'feat', spec_tier: 'complex', plan_slug: 'master' })
    expect((state().verification as Record<string, unknown>).plan_slug, 'mutation: plan_slug recorded with the auditor off').toBeUndefined()
  })

  it('starts with any master plan and creates no auditor folder', async () => {
    settings()
    verified('master')
    const out = await phaseCodeStartHandler({ project_root: root, spec_ref: 'feat', spec_slug: 'feat', spec_tier: 'standard', plan_slug: 'other' }, { auditorDeps: { home, now: NOW } })
    expect(out.status, 'mutation: the check runs with the auditor off').toBe('started')
    if (out.status !== 'started') return
    expect(out.hints.some((h) => h.includes('Auditor'))).toBe(false)
    expect(existsSync(join(root, '.rsct', 'auditor'))).toBe(false)
    expect(existsSync(join(home, '.rsct'))).toBe(false)
  })
})

describe('the auditor in rsct_load_context', () => {
  it('says the machine has no auditor, or one not approved yet, when the project turns it on', () => {
    settings({ enabled: true, tiers: ['complex'] })
    const none = auditorContext(root, home)
    expect(none.block).toMatchObject({ enabled: true, tiers: ['complex'], machine: 'unconfigured', removed_at: null })
    expect(none.hints.join('\n')).toContain('no auditor is configured on this machine')
    writeAuditorConfig(OPENAI_CONFIG, 'fake-key.Abc_123-xyz', home)
    const pending = auditorContext(root, home)
    expect(pending.block?.machine, 'mutation: a saved configuration read as approved').toBe('not_approved')
    expect(pending.hints.join('\n')).toContain('inside run alone the auditor is skipped')
  })

  it('warns about a broken block even with the auditor off, and says nothing when there is no block', () => {
    settings({ enabled: 'yes' })
    const broken = auditorContext(root, home)
    expect(broken.block).toBeNull()
    expect(broken.hints.join('\n'), 'mutation: the warning dropped when off').toContain('"auditor.enabled" is not true or false')
    settings()
    expect(auditorContext(root, home)).toEqual({ block: null, hints: [] })
  })

  it('adds the field only when the auditor is on', async () => {
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    settings()
    expect('auditor' in (await loadContextHandler({ project_root: root })), 'mutation: the field always present').toBe(false)
    settings({ enabled: true })
    const on = await loadContextHandler({ project_root: root })
    expect(on.auditor?.machine).toBe('unconfigured')
  })
})
