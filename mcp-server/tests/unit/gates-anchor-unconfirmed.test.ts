import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inCallScope } from '../../src/lib/call-scope.js'
import type { GitExecutor } from '../../src/lib/git.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { anchorFor, clearAnchorCache, failureHints, worktreeTopOf } from '../../src/lib/repo-anchor.js'
import { checkBranchHandler } from '../../src/tools/check-branch.js'
import { checkSecretsHandler } from '../../src/tools/check-secrets.js'
import { committedMemory } from '../../src/lib/memory-ask.js'
import { phaseCodeStartHandler } from '../../src/tools/phase-code-start.js'
import { phaseReviewCompleteHandler } from '../../src/tools/phase-review-complete.js'
import { phaseStatusHandler } from '../../src/tools/phase-status.js'
import { requestCommitHandler } from '../../src/tools/request-commit.js'
import { requestMergeHandler } from '../../src/tools/request-merge.js'
import { requestPushHandler } from '../../src/tools/request-push.js'
import { requestRebaseHandler } from '../../src/tools/request-rebase.js'
import { statusHandler } from '../../src/tools/status.js'
import type * as GitLaunch from '../../src/lib/git-launch.js'

const launched = vi.hoisted(() => ({ count: 0, fail: null as null | ((args: readonly string[]) => boolean) }))

vi.mock('../../src/lib/git-launch.js', async (original) => {
  const real = await original<typeof GitLaunch>()
  const counted = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A): R => {
    launched.count += 1
    return run(...args)
  }
  return {
    ...real,
    runGitText: counted((...args: Parameters<typeof real.runGitText>) => {
      if (launched.fail?.(args[0])) throw Object.assign(new Error('git failed'), { status: 128, stderr: 'fatal: simulated failure of this git call\n' })
      return real.runGitText(...args)
    }),
    runGitBuffer: counted(real.runGitBuffer),
    spawnGit: counted(real.spawnGit),
    spawnGitSync: counted(real.spawnGitSync),
    spawnGitSyncBuffer: counted(real.spawnGitSyncBuffer),
  }
})

const NOW = new Date('2027-01-01T12:00:00.000Z')
const TRUST_LINE = "git refuses a folder that another user owns: add the folder git names to git's safe.directory only if you trust its owner."

let base: string
let root: string
let shown: DialogOptions[]
let executed: string[][]

function git(...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' })
}

const promptFn = async (o: DialogOptions): Promise<DialogResult> => {
  shown.push(o)
  return { response: 'yes', channel: 'windows' }
}

const gitExecutor: GitExecutor = (_cwd, args) => {
  executed.push(args)
  return { ok: true, stdout: '', stderr: '', exitCode: 0 }
}

function approval(scope: string): Record<string, unknown> {
  return { timestamp: new Date(NOW.getTime() - 5000).toISOString(), action_scope: scope, reason: 'the developer approved this step in the chat' }
}

const GATES: Array<{ name: string; call: () => Promise<{ reject_kind: string | null; reason: string | null; hints: string[] }> }> = [
  { name: 'commit', call: () => requestCommitHandler({ project_root: root, message: 'feat: x', dev_approval: approval('commit') }, { promptFn, gitExecutor, now: NOW }) },
  { name: 'push', call: () => requestPushHandler({ project_root: root, remote: 'nowhere', dev_approval: approval('push') }, { promptFn, gitExecutor, now: NOW }) },
  { name: 'merge', call: () => requestMergeHandler({ project_root: root, source_branch: 'main', dev_approval: approval('merge') }, { promptFn, gitExecutor, now: NOW }) },
  { name: 'rebase', call: () => requestRebaseHandler({ project_root: root, ref: 'main', dev_approval: approval('rebase') }, { promptFn, gitExecutor, now: NOW }) },
]

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-gates-anchor-')))
  root = join(base, 'repo')
  mkdirSync(root)
  git('init', '-q', '-b', 'main')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git('add', 'a.txt')
  git('commit', '-q', '-m', 'base')
  shown = []
  executed = []
  clearAnchorCache()
})

afterEach(() => {
  launched.fail = null
  vi.unstubAllEnvs()
  clearAnchorCache()
  rmSync(base, { recursive: true, force: true })
})

describe('the four gates, while git cannot confirm the repository', () => {
  beforeEach(() => {
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    expect(anchorFor(root).cause, 'precondition: git refuses the folder').toBe('not_trusted')
    launched.count = 0
  })

  for (const gate of GATES) {
    it(`refuses the ${gate.name} first, after one git call, with no dialog`, async () => {
      const out = await inCallScope(() => gate.call())
      expect(out.reject_kind, `mutation: the anchor check dropped from the ${gate.name} gate`).toBe('anchor_unconfirmed')
      expect(launched.count, `mutation: the ${gate.name} gate reads git before it checks the anchor`).toBe(1)
      expect(executed, `mutation: the ${gate.name} gate runs another check before the anchor`).toEqual([])
      expect(shown).toEqual([])
      expect(out.reason, `mutation: another refusal of the anchor answers first in the ${gate.name} gate`).toMatch(/^RSCT refuses this \w+, because git could not confirm which repository this folder belongs to: git refuses the folder because another user owns it — git said: "fatal: detected dubious ownership/)
      expect(out.reason).toContain('Nothing was changed and no dialog was shown.')
      expect(out.hints, `mutation: the safe.directory line dropped from the ${gate.name} hints`).toContain(TRUST_LINE)
    })
  }
})

describe('a .git git passed over, and a repository that changed', () => {
  it('refuses the four gates first, and check-branch and check-secrets say git could not confirm the repository', async () => {
    const inner = join(root, 'inner')
    mkdirSync(join(inner, '.git'), { recursive: true })
    root = inner
    expect(anchorFor(root).cause, 'precondition: git passed over the .git of the folder').toBe('unused_git')
    const words = `git could not confirm which repository this folder belongs to: a .git at ${inner.replace(/\\/g, '/')} that git did not use`
    for (const gate of GATES) {
      launched.count = 0
      const out = await inCallScope(() => gate.call())
      expect(out.reject_kind, `mutation: the ${gate.name} gate goes on with the outer repository`).toBe('anchor_unconfirmed')
      expect(launched.count, `mutation: the ${gate.name} gate reads git again before it refuses`).toBe(1)
      expect(out.reason).toContain(words)
      expect(out.hints, `mutation: the hint for a .git git passed over dropped from the ${gate.name} hints`).toContain(failureHints('unused_git')[0])
    }
    expect(shown).toEqual([])
    expect(executed).toEqual([])
    const branch = await checkBranchHandler({ project_root: root })
    expect(branch.in_git_repo).toBe(false)
    expect(branch.hints.join('\n'), 'mutation: check-branch says the folder is outside git').not.toContain('Not inside a git repository')
    expect(branch.hints.join('\n')).toContain(words)
    const secrets = await checkSecretsHandler({ project_root: root })
    expect(secrets.read_error, 'mutation: a folder git passed over scanned as an empty diff').not.toBeNull()
    expect(secrets.hints.join('\n'), 'mutation: check-secrets says the scan of a folder outside git came back empty').not.toContain('secrets scan returned empty')
    expect(secrets.hints.join('\n'), 'mutation: the what-if way out left out of the failure').toContain(`${words} (git cannot read it, or it is not a repository) — nothing was scanned. Pass \`diff_override\` for what-if checks.`)
  })

  it('refuses the four gates once the repository of the start went away, and says to restart', async () => {
    expect(anchorFor(root).status).toBe('same')
    renameSync(join(root, '.git'), join(root, '.git-away'))
    for (const gate of GATES) {
      const out = await inCallScope(() => gate.call())
      expect(out.reject_kind, `mutation: the ${gate.name} gate adopts the folder outside git`).toBe('anchor_unconfirmed')
      expect(out.reason).toContain('restart Claude Code')
      expect(out.hints).toContain(failureHints('repository_changed')[0])
    }
    expect(shown).toEqual([])
  })
})

describe('the gates once git confirms the repository', () => {
  it('go on to their own checks', async () => {
    for (const gate of GATES) {
      const out = await gate.call()
      expect(out.reject_kind, `mutation: the ${gate.name} gate refuses whatever the anchor says`).not.toBe('anchor_unconfirmed')
      expect(out.hints, `mutation: the safe.directory line shown while git trusts the folder (${gate.name})`).not.toContain(TRUST_LINE)
    }
  })
})

describe('the memory of a commit, while git cannot confirm the repository', () => {
  it('cannot be listed, and says why', () => {
    writeFileSync(join(root, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', memory: { enabled: true } }))
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    const memory = committedMemory(root, () => ['docs/decisions.md'])
    expect(memory !== null && 'unreadable' in memory, 'mutation: an unknown top read as the project folder').toBe(true)
    if (memory === null || !('unreadable' in memory)) return
    expect(memory.unreadable).toMatch(/^the project memory switch could not be read, because git could not confirm which repository this folder belongs to: .*dubious ownership/)
  })
})

describe('rsct_status and rsct_phase_status, while git cannot confirm the repository', () => {
  beforeEach(() => {
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  })

  it('show the state of the folder and say what it means', async () => {
    const status = await statusHandler({ project_root: root })
    const phase = await phaseStatusHandler({ project_root: root })
    for (const out of [status, phase]) {
      expect(out.worktree.state, 'mutation: the state of the folder not read from the shared answer').toBe('unknown')
      expect(out.worktree.said).toMatch(/dubious ownership/)
      const warning = out.hints.find((h) => h.startsWith('⚠ git could not confirm which repository this folder belongs to'))
      expect(warning, 'mutation: the warning of the unconfirmed repository dropped').toBeDefined()
      expect(warning).toContain('Until git answers, commits, pushes, merges and rebases are refused')
      expect(out.hints, 'mutation: the safe.directory line dropped').toContain(TRUST_LINE)
    }
  })
})

describe('run alone, while git cannot tell the main worktree of a linked one', () => {
  let wt: string

  function state(value: Record<string, unknown>): void {
    mkdirSync(join(wt, '.rsct'), { recursive: true })
    writeFileSync(join(wt, '.rsct', 'phase-state.json'), JSON.stringify(value))
  }

  beforeEach(() => {
    wt = join(base, 'wt')
    git('worktree', 'add', '-q', wt, '-b', 'wt-branch')
    writeFileSync(join(wt, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' } }))
    writeFileSync(join(wt, 'plan_feat-x.md'), '| Status | in-progress |\n')
    writeFileSync(join(wt, 'progress_feat-x.md'), '# progress\n')
    clearAnchorCache()
    launched.fail = (args) => args[0] === 'worktree' && args[1] === 'list'
    expect(anchorFor(wt).cause, 'precondition: the main worktree cannot be read').toBe('git_failed')
    expect(worktreeTopOf(wt).state, 'precondition: the top of the linked worktree is known').toBe('repo')
  })

  it('run alone is not started, and no dialog is shown', async () => {
    state({ verification: { spec_ref: 'feat-x', spec_tier: 'standard', started_at: '2027-01-01T11:30:00.000Z', completed_at: '2027-01-01T11:55:00.000Z' } })
    const out = await phaseCodeStartHandler(
      { project_root: wt, spec_ref: 'feat-x', spec_tier: 'standard', plan_slug: 'feat-x', scope_globs: ['src/**'], run_alone: true, dev_approval: approval('code_start:run_alone') },
      { now: NOW, promptFn },
    )
    expect(out.status).toBe('run_alone_gate_rejected')
    if (out.status !== 'run_alone_gate_rejected') return
    expect(out.reject_kind).toBe('anchor_unconfirmed')
    expect(out.reason, 'mutation: a home git cannot tell taken as the root').toBe(
      'RSCT cannot tell whether a task run alone waits at the root of the repository, because git could not confirm which repository this folder belongs to: git failed — git said: "fatal: simulated failure of this git call". Run alone was not started and no dialog was shown.',
    )
    expect(shown).toEqual([])
  })

  it('a REVIEW with phases waiting is refused before their dialogs', async () => {
    state({ phase: 'review', spec_slug: 'feat-x', run_alone: { spec_slug: 'feat-x', approved_at: '2027-01-01T11:00:00.000Z', active: true, pending: [{ phase: 'code', completed_at: '2027-01-01T11:10:00.000Z' }] } })
    const out = await phaseReviewCompleteHandler({ project_root: wt, spec_ref: 'feat-x', dev_approval: approval('review_complete:spec_ref=feat-x') }, { now: NOW, promptFn })
    expect(out.reject_kind).toBe('anchor_unconfirmed')
    expect(out.reason, 'mutation: the REVIEW goes on while the home of the record is not known').toMatch(/^RSCT cannot tell whether a task run alone waits at the root of the repository, because .*Nothing was approved and no dialog was shown\.$/)
    expect(shown).toEqual([])
  })
})
