import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditorCommitChange, auditorCommitFacts, auditorLoosening, effectiveAuditor, readAuditorBlock } from '../../src/lib/auditor-project.js'
import { defaultGitExecutor, type HeadFile } from '../../src/lib/git.js'
import { checkAuditorDefinition } from '../../src/lib/auditor-subagent.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { judgeRsctConfigWrite } from '../../src/lib/settings-write-guard.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import type { PlanAuthorizationBlock } from '../../src/lib/phase-scope.js'
import { requestCommitHandler } from '../../src/tools/request-commit.js'
import { recordMint } from '../plan-token-fixture.js'
import { commitAll, git, initSweepRepo } from '../sweep-repo.js'

let base: string
let project: string

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

function settings(auditor?: unknown): string {
  return JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, ...(auditor !== undefined && { auditor }) })
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-project-')))
  project = join(base, 'proj')
  mkdirSync(project, { recursive: true })
  mkdirSync(join(base, 'home'), { recursive: true })
  vi.stubEnv('HOME', join(base, 'home'))
  vi.stubEnv('USERPROFILE', join(base, 'home'))
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

describe('the auditor block of .rsct.json', () => {
  it('is on only with enabled true, and a wrong field takes its default without switching the block off', () => {
    expect(readAuditorBlock({ enabled: true })).toEqual({ enabled: true, tiers: ['small', 'standard', 'complex'], local_only: false, require_eval: false, warnings: [] })
    const odd = readAuditorBlock({ enabled: true, tiers: 'x', local_only: 'yes', extra: 1 })
    expect(odd.enabled, 'mutation: a wrong field switches the whole block off').toBe(true)
    expect(odd.tiers).toEqual(['small', 'standard', 'complex'])
    expect(odd.local_only).toBe(false)
    expect(odd.warnings).toHaveLength(3)
    expect(readAuditorBlock({ enabled: 'true' }).enabled, 'mutation: a string read as on').toBe(false)
    expect(readAuditorBlock({ enabled: 'true' }).warnings[0]).toContain('"auditor.enabled" is not true or false')
    expect(readAuditorBlock([true]).enabled).toBe(false)
    expect(readAuditorBlock({ enabled: true, tiers: ['complex', 'trivial'] }).tiers, 'mutation: tiers kept in the order written').toEqual(['trivial', 'complex'])
    expect(readAuditorBlock({ enabled: true, tiers: [] }).tiers).toEqual(['small', 'standard', 'complex'])
  })

  it('counts as on when the working copy or the last commit says on, and joins their tiers and flags', () => {
    put(join(project, '.rsct.json'), settings({ enabled: false, tiers: ['complex'] }))
    const head = (text: string | null) => () => (): HeadFile => (text === null ? { state: 'absent' } : { state: 'present', text })
    expect(effectiveAuditor(project, head(null)).enabled).toBe(false)
    const fromHead = effectiveAuditor(project, head(settings({ enabled: true, tiers: ['standard'], local_only: true })))
    expect(fromHead.enabled, 'mutation: the last commit ignored').toBe(true)
    expect(fromHead.tiers).toEqual(['standard'])
    expect(fromHead.local_only).toBe(true)
    put(join(project, '.rsct.json'), settings({ enabled: true, tiers: ['complex'], require_eval: true }))
    const both = effectiveAuditor(project, head(settings({ enabled: true, tiers: ['standard'] })))
    expect(both.tiers, 'mutation: the tiers of one side dropped').toEqual(['standard', 'complex'])
    expect(both.require_eval, 'mutation: a flag of the working copy ignored').toBe(true)
    expect(effectiveAuditor(project, head(settings({ enabled: 'x' }))).warnings.some((w) => w.endsWith('(.rsct.json at HEAD)'))).toBe(true)
  })

  it('reads the last commit of the repository and the folders above the project', () => {
    initSweepRepo(base)
    put(join(base, '.rsct.json'), settings({ enabled: true }))
    commitAll(base)
    put(join(base, '.rsct.json'), settings())
    expect(effectiveAuditor(project).enabled, 'mutation: only the project folder read').toBe(true)
  })
})

describe('the auditor while git cannot confirm the repository', () => {
  function gitRefuses(): void {
    clearAnchorCache()
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  }

  it('is taken as on, for every tier and with both flags, and says why in git words', () => {
    initSweepRepo(project)
    put(join(project, '.rsct.json'), settings({ enabled: false }))
    commitAll(project)
    gitRefuses()
    const taken = effectiveAuditor(project)
    expect(taken, 'mutation: a git failure reads the auditor off, or from the folder alone').toMatchObject({ enabled: true, tiers: ['trivial', 'small', 'standard', 'complex'], local_only: true, require_eval: true })
    expect(taken.warnings).toHaveLength(1)
    expect(taken.warnings[0]).toMatch(/git could not confirm which repository this folder belongs to: .*dubious ownership/)
  })

  it('is taken as on for a project folder that does not exist', () => {
    const taken = effectiveAuditor(join(base, 'gone'))
    expect(taken.enabled, 'mutation: a missing project folder read as a folder outside git').toBe(true)
    expect(taken.warnings[0]).toContain('the folder does not exist')
  })

  it('is taken as on when git cannot read a .rsct.json at HEAD', () => {
    put(join(project, '.rsct.json'), settings({ enabled: false }))
    const failed = () => (): HeadFile => ({ state: 'failed', said: 'fatal: bad object HEAD' })
    const taken = effectiveAuditor(project, failed)
    expect(taken.enabled, 'mutation: a failed read at HEAD counted as no file').toBe(true)
    expect(taken.warnings[0]).toContain('fatal: bad object HEAD')
  })

  it('fails the definition check and reads no commit change, in git words', () => {
    initSweepRepo(project)
    gitRefuses()
    const definition = checkAuditorDefinition(project, join(base, 'home'))
    expect(definition.ok).toBe(false)
    if (!definition.ok) expect(definition.detail, 'mutation: only the project folder checked while git fails').toMatch(/dubious ownership/)
    expect(auditorCommitChange(project, ['.rsct.json'], 'a'.repeat(40), 'b'.repeat(40), defaultGitExecutor, false), 'mutation: the change read with the folder as the top while git fails').toBeNull()
  })
})

describe('the agent cannot loosen the auditor', () => {
  const on = (more: Record<string, unknown> = {}) => ({ auditor: { enabled: true, ...more } })

  it('names a switch off, a tier taken out or a changed flag, and lets the auditor be switched on or widened', () => {
    expect(auditorLoosening(on(), {}), 'mutation: switching off passes').toBe('switch the auditor off')
    expect(auditorLoosening(on(), { auditor: { enabled: 'yes' } })).toBe('switch the auditor off')
    expect(auditorLoosening(on({ tiers: ['standard', 'complex'] }), on({ tiers: ['complex'] })), 'mutation: a tier taken out passes').toBe('take a tier out of the auditor')
    expect(auditorLoosening(on(), on({ local_only: true })), 'mutation: tightening local_only passes as the agent').toBe('change local_only or require_eval of the auditor')
    expect(auditorLoosening(on({ require_eval: true }), on())).toBe('change local_only or require_eval of the auditor')
    expect(auditorLoosening({}, on()), 'mutation: switching on refused').toBeNull()
    expect(auditorLoosening(on({ tiers: ['complex'] }), on({ tiers: ['standard', 'complex'] }))).toBeNull()
    expect(auditorLoosening(on({ tiers: ['complex'] }), on({ tiers: 'x' })), 'mutation: a wrong tiers value read as a loosening').toBeNull()
    expect(auditorLoosening({ auditor: { enabled: false, local_only: true } }, { auditor: { enabled: false } }), 'mutation: a block that was never on is judged').toBeNull()
  })

  it('refuses an Edit or a Write of .rsct.json that loosens it', () => {
    const file = join(project, '.rsct.json')
    const current = settings({ enabled: true })
    const read = () => current
    const off = judgeRsctConfigWrite('Write', { file_path: file, content: settings({ enabled: false }) }, file, read)
    expect(off, 'mutation: the write guard ignores the auditor').toEqual({ block: true, reason: 'this write would switch the auditor off ("auditor" in .rsct.json); that is the developer\'s own edit' })
    expect(judgeRsctConfigWrite('Edit', { file_path: file, old_string: '"enabled":true', new_string: '"enabled":true,"tiers":["complex"]' }, file, read).block).toBe(true)
    expect(judgeRsctConfigWrite('Write', { file_path: file, content: settings({ enabled: true, tiers: ['trivial', 'small', 'standard', 'complex'] }) }, file, read)).toEqual({ block: false })
    expect(judgeRsctConfigWrite('Write', { file_path: file, content: settings({ enabled: true }) }, file, () => settings())).toEqual({ block: false })
    expect(judgeRsctConfigWrite('Write', { file_path: file, content: settings({ enabled: true, local_only: true }) }, file, () => settings()).block, 'mutation: a flag set while switching on passes').toBe(true)
  })
})

describe('a .rsct.json that git cannot read in the commit', () => {
  it('refuses only when the auditor is on, and is skipped otherwise', () => {
    const failing = () => ({ ok: false, stdout: '', stderr: 'boom', exitCode: 128 })
    expect(auditorCommitChange(project, ['.rsct.json'], 'base', 'tree', failing, true)).toBeNull()
    expect(auditorCommitChange(project, ['.rsct.json'], 'base', 'tree', failing, false), 'mutation: a failed read refuses with the auditor off').toEqual({ files: [], loosening: [] })
  })

  it('refuses a list of paths git cannot give only when the auditor is on', () => {
    const failing = () => ({ ok: false, stdout: '', stderr: 'boom', exitCode: 128 })
    put(join(project, '.rsct.json'), settings())
    expect(auditorCommitFacts(project, null, { base: 'b', tree: 't' }, failing), 'mutation: an unreadable list refuses with the auditor off').toEqual({ files: [], loosening: [] })
    put(join(project, '.rsct.json'), settings({ enabled: true }))
    expect(auditorCommitFacts(project, null, { base: 'b', tree: 't' }, failing), 'mutation: an unreadable list passes with the auditor on').toBeNull()
    expect(auditorCommitFacts(project, ['.rsct.json'], { base: 'b', tree: 't' }, failing), 'mutation: a failed read passes with the auditor on').toBeNull()
  })
})

describe('a commit that changes the auditor', () => {
  function repo(before: string, after: string): void {
    initSweepRepo(project)
    writeFileSync(join(project, '.rsct.json'), before)
    commitAll(project)
    git(project, 'checkout', '-q', '-b', 'feat/x')
    writeFileSync(join(project, '.rsct.json'), after)
    put(join(project, 'notes.txt'), 'x\n')
    git(project, 'add', '-A')
  }

  function batch(): void {
    const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString()
    const t: PlanAuthorizationBlock = { plan_slug: 'p', branch: 'feat/x', covers: ['commit'], authorized_at: at(-1), expires_at: at(60), max_actions: 5, actions_used: 0, approval_ref: { action_scope: 'plan_authorize:p', timestamp: at(-1) } }
    put(join(project, 'plan_p.md'), '# Plan\n\n| Status | in progress |\n\n## Phases & parallelization\n\n| Phase | Goal | File group (scope_globs) | Group | Depends on |\n|---|---|---|---|---|\n| 1 | m | src/** | A | — |\n')
    put(join(project, '.rsct', 'phase-state.json'), JSON.stringify({ plan_authorization: t }))
    recordMint(project, t)
  }

  async function dialog(): Promise<string> {
    const prompts: DialogOptions[] = []
    const promptFn = async (options: DialogOptions): Promise<DialogResult> => {
      prompts.push(options)
      return { response: 'yes', channel: 'windows' }
    }
    const dev_approval = { timestamp: new Date(Date.now() - 5000).toISOString(), action_scope: 'commit: settings', reason: 'the developer approves the settings commit' }
    const out = await requestCommitHandler({ project_root: project, message: 'chore: settings', dev_approval }, { promptFn })
    expect(out.status).toBe('committed')
    return prompts[0]!.message
  }

  it('refuses the batch token when it switches the auditor off, without spending an action', async () => {
    repo(settings({ enabled: true }), settings({ enabled: false }))
    batch()
    const refused = await requestCommitHandler({ project_root: project, message: 'chore: settings' }, {})
    expect(refused.reject_kind, 'mutation: a plan token covers switching the auditor off').toBe('auditor_changed')
    expect(refused.reason).toContain('.rsct.json: switch the auditor off')
    const token = (JSON.parse(readFileSync(join(project, '.rsct', 'phase-state.json'), 'utf8')) as { plan_authorization: PlanAuthorizationBlock }).plan_authorization
    expect(token.actions_used, 'mutation: the refusal spends an action').toBe(0)
    expect(await dialog(), 'mutation: the dialog hides the loosening').toContain('⚠ This commit switches the auditor off or loosens it: .rsct.json: switch the auditor off')
  })

  it('does not count switching it on as loosening, and names the change in a dialog', async () => {
    repo(settings(), settings({ enabled: true }))
    batch()
    const refused = await requestCommitHandler({ project_root: project, message: 'chore: settings' }, {})
    expect(refused.reject_kind, 'mutation: switching on counted as loosening').toBe('auditor_unreviewed')
    expect(await dialog()).toContain('This commit changes the auditor settings in .rsct.json')
    writeFileSync(join(project, '.rsct.json'), settings({ enabled: true, tiers: ['trivial', 'small', 'standard', 'complex'] }))
    git(project, 'add', '-A')
    expect(await dialog()).toContain('This commit changes the auditor settings in .rsct.json')
  })

  it('says nothing while the auditor was never on', async () => {
    repo(settings(), settings({ enabled: false, local_only: true }))
    batch()
    expect((await requestCommitHandler({ project_root: project, message: 'chore: settings' }, {})).status).toBe('committed')
    put(join(project, 'notes.txt'), 'y\n')
    git(project, 'add', '-A')
    const shown = await dialog()
    expect(shown, 'mutation: an auditor line with the auditor off').not.toContain('auditor settings')
    expect(shown).not.toContain('loosens it')
  })
})
