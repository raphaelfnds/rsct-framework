import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

import { defaultGitExecutor, type GitExecutor } from '../../src/lib/git.js'
import type { DialogOptions } from '../../src/lib/os-dialog.js'
import { planDocOfBranch } from '../../src/lib/plan.js'
import { requestMergeHandler, type RequestMergeOutput } from '../../src/tools/request-merge.js'
import { requestPushHandler, type RequestPushOutput } from '../../src/tools/request-push.js'
import { requestRebaseHandler, type RequestRebaseOutput } from '../../src/tools/request-rebase.js'

const NOW = new Date('2026-12-13T12:00:00.000Z')
const REASON = 'urgent fix the developer asked for'

let base: string
let root: string
let stamp = 0
let shown: string[] = []

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}
function put(rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
function commit(message: string): string {
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', message)
  return git('rev-parse', 'HEAD')
}
const item = (id: string, status: string): string => `### ${id} — Title ${id}\n**Status**: ${status}\n\n`
const roadmap = (...items: Array<[string, string]>): void =>
  put('documentation/roadmap.md', `# Roadmap\n\n## Items\n\n${items.map(([id, status]) => item(id, status)).join('')}`)
const plan = (line: string | null, branch = 'feat/x', name = 'plan_x.md'): void =>
  put(name, `# Plan\n\n| Branch | ${branch} |\n\n${line === null ? '' : `## Roadmap item\n\n${line}\n`}`)

const common = (): Record<string, unknown> => {
  stamp += 1
  return {
    project_root: root,
    dev_approval: {
      timestamp: new Date(NOW.getTime() - stamp * 1000).toISOString(),
      action_scope: 'integration:test',
      reason: 'integration for the roadmap tests',
      override_protected_branch: { reason: 'the fixture pushes to a protected branch' },
    },
    pre_merge_ack: {
      plan_complete: true,
      adr_confirmed: true,
      issues_resolved: true,
      hygiene_swept: true,
      note: 'swept for the roadmap tests',
      files_swept: ['documentation/roadmap.md', 'app/documentation/roadmap.md', 'work.txt', 'other.txt', 'app/work.txt', 'app/.rsct.json'],
    },
  }
}
const internal = (gitExecutor?: GitExecutor) => ({
  now: NOW,
  promptFn: async (options: DialogOptions) => {
    shown.push(options.message)
    return { response: 'yes', channel: 'linux' } as const
  },
  ...(gitExecutor !== undefined && { gitExecutor }),
})
const merge = async (extra: Record<string, unknown> = {}, executor?: GitExecutor): Promise<RequestMergeOutput> =>
  (await requestMergeHandler({ ...common(), source_branch: 'feat/x', ...extra }, internal(executor))) as RequestMergeOutput
const rebase = async (mode: 'rebase' | 'squash', ref: string): Promise<RequestRebaseOutput> =>
  (await requestRebaseHandler({ ...common(), mode, ref }, internal())) as RequestRebaseOutput
const push = async (branch: string, executor?: GitExecutor): Promise<RequestPushOutput> =>
  (await requestPushHandler({ ...common(), branch }, internal(executor))) as RequestPushOutput

const degraded = (): unknown[] => {
  const log = join(root, '.rsct', 'audit.log')
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string }).filter((e) => e.event === 'roadmap.check_degraded')
}
const refused = (out: { status: string; reject_kind: string | null; reason: string | null }, kind: string, why: string): void => {
  expect({ status: out.status, kind: out.reject_kind }).toEqual({ status: 'rejected', kind })
  expect(out.reason).toContain(why)
  expect(out.reason).toContain('no dialog was shown')
  expect(shown).toEqual([])
}

beforeEach(() => {
  stamp = 0
  shown = []
  base = mkdtempSync(join(tmpdir(), 'rsct-roadmap-int-'))
  root = join(base, 'repo')
  mkdirSync(root)
  git('init', '-q', '--template=')
  git('config', 'user.email', 't@example.invalid')
  git('config', 'user.name', 't')
  git('config', 'core.autocrlf', 'false')
  git('config', 'commit.gpgsign', 'false')
  git('symbolic-ref', 'HEAD', 'refs/heads/integ')
  put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 't', org: 't' }, protected_branches: ['main'] }))
  put('.gitignore', '.rsct/\nplan_*.md\nprogress_*.md\nspec_*.md\n')
  roadmap(['RM-001', 'in progress'], ['RM-002', 'planned'], ['RM-003', 'done'])
  commit('init')
  git('checkout', '-q', '-b', 'feat/x')
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('merge — the plan line against the roadmap the branch brings', () => {
  it('completes: refuses until the item is done in the branch, not only on disk', async () => {
    plan('RM-001 — completes')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_not_updated', 'the plan completes RM-001, still in progress')
    expect((await merge()).reason).toContain('`RM-001 — advances`')

    git('checkout', '-q', 'feat/x')
    roadmap(['RM-001', 'done'], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('done')
    git('checkout', '-q', 'integ')
    const out = await merge()
    expect(out.status).toBe('merged')
    expect(shown[0]).toContain('Roadmap: completes RM-001 "Title RM-001", done at this commit.')
    expect(shown[0]).not.toContain('go BACK')
    expect(degraded()).toEqual([])
  })

  it.each([
    ['planned', 'which is planned'],
    ['done', 'which is done'],
    ['dropped — replaced by the partner product', 'which is dropped'],
    ['WIP', 'without a readable status'],
  ])('advances: refuses an item this change leaves %s', async (status, why) => {
    plan('RM-001 — advances')
    roadmap(['RM-001', status], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('work')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_not_updated', why)
  })

  it('advances: accepts in progress, and done when it was done before this change', async () => {
    plan('RM-001 — advances')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    expect(shown[0]).toContain('Roadmap: advances RM-001 "Title RM-001", in progress at this commit.')

    git('checkout', '-q', '-b', 'feat/y')
    plan('RM-003 — advances', 'feat/y', 'plan_y.md')
    put('other.txt', 'y\n')
    commit('more')
    git('checkout', '-q', 'integ')
    expect((await merge({ source_branch: 'feat/y' })).status).toBe('merged')
  })

  it('refuses when the roadmap is not committed, or the id is missing or repeated there', async () => {
    plan('RM-009 — completes')
    commit('work')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_not_updated', 'no such item')

    git('checkout', '-q', 'feat/x')
    roadmap(['RM-009', 'done'], ['RM-009', 'done'])
    commit('twice')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_not_updated', 'that id 2 times')

    git('checkout', '-q', 'feat/x')
    git('rm', '-q', '-r', 'documentation')
    commit('gone')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_not_updated', 'documentation/roadmap.md is not in')
  })

  it('refuses a plan with no valid line, and says what to write', async () => {
    plan(null)
    commit('work')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_line_invalid', 'plan_x.md has no "## Roadmap item" section')
    expect((await merge()).reason).toContain('`outside the roadmap: <reason>`')
  })

  it('outside the roadmap: shows the warning above the footer and the reason below it', async () => {
    plan(`outside the roadmap: ${REASON}`)
    commit('work')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    const text = shown[0] ?? ''
    expect(text.indexOf('⚠ Roadmap: this plan is OUTSIDE the roadmap.')).toBeGreaterThan(0)
    expect(text.indexOf('⚠ Roadmap: this plan is OUTSIDE')).toBeLessThan(text.indexOf('\nRepository: '))
    expect(text.indexOf(`Agent's reason for staying outside the roadmap: "${REASON}"`)).toBeGreaterThan(text.indexOf('\nRepository: '))
  })

  it('the open progress items are still refused first, with the old message', async () => {
    plan('RM-001 — completes')
    put('progress_x.md', '- [ ] still open\n')
    commit('work')
    git('checkout', '-q', 'integ')
    expect((await merge()).reject_kind).toBe('pre_merge_ack_incomplete')
  })
})

describe('merge — what moves in the roadmap, with or without a plan', () => {
  it('shows a status that goes back and an item that disappears, and says no plan was found', async () => {
    roadmap(['RM-001', 'planned'], ['RM-003', 'done'], ['RM-004', 'done'])
    commit('back')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    expect(shown[0]).toContain('⚠ Roadmap items that go BACK with this change:\n• RM-001 "Title RM-001": in progress → planned\n• RM-002 "Title RM-002": removed')
    expect(shown[0]).toContain("Roadmap line not checked: no plan file here has Branch = 'feat/x'.")
    expect(shown[0]).not.toContain('RM-003')
    expect(shown[0]).not.toContain('RM-004')
  })

  it('an item another branch finished meanwhile does not count as going back', async () => {
    plan('RM-002 — advances')
    roadmap(['RM-001', 'in progress'], ['RM-002', 'in progress'], ['RM-003', 'done'])
    commit('mine')
    git('checkout', '-q', 'integ')
    git('checkout', '-q', '-b', 'feat/other')
    put('documentation/roadmap.md', `# Roadmap\n\nNew intro.\n\n## Items\n\n${item('RM-001', 'done')}${item('RM-002', 'planned')}${item('RM-003', 'done')}`)
    commit('theirs')
    git('checkout', '-q', 'integ')
    git('merge', '-q', '--ff-only', 'feat/other')
    await merge()
    expect(shown).toHaveLength(1)
    expect(shown[0]).not.toContain('go BACK')
  })

  it('dropped: needs a reason when this change drops it, and leaving dropped is going back', async () => {
    roadmap(['RM-001', 'dropped'], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('drop')
    git('checkout', '-q', 'integ')
    refused(await merge(), 'roadmap_not_updated', 'RM-001 is dropped in documentation/roadmap.md with no reason')

    git('checkout', '-q', 'feat/x')
    roadmap(['RM-001', 'dropped — replaced by the partner product'], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('why')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    expect(shown[0]).not.toContain('go BACK')

    git('checkout', '-q', '-b', 'feat/z')
    roadmap(['RM-001', 'done'], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('revive')
    git('checkout', '-q', 'integ')
    expect((await merge({ source_branch: 'feat/z' })).status).toBe('merged')
    expect(shown[1]).toContain('RM-001 "Title RM-001": dropped → done')
  })

  it('an item already dropped with no reason does not stop an unrelated change', async () => {
    git('checkout', '-q', 'integ')
    roadmap(['RM-001', 'dropped'], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('dropped before RSCT checked')
    git('checkout', '-q', '-B', 'feat/x')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    expect(shown[0]).not.toContain('go BACK')
  })

  it('a removed roadmap is one line, not one per item', async () => {
    git('rm', '-q', '-r', 'documentation')
    commit('gone')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    expect(shown[0]).toContain('⚠ Roadmap: this change removes documentation/roadmap.md.')
    expect(shown[0]).not.toContain('go BACK')
  })
})

describe('merge — when git cannot answer', () => {
  const failing = (command: string): GitExecutor => (cwd, args) =>
    args[0] === command ? { ok: false, stdout: '', stderr: 'broken', exitCode: 128 } : defaultGitExecutor(cwd, args)

  it('never refuses: says so in the dialog and records it', async () => {
    plan('RM-001 — completes')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    expect((await merge({}, failing('ls-tree'))).status).toBe('merged')
    expect(shown[0]).toContain('⚠ Roadmap only partly checked: git could not read documentation/roadmap.md at ')
    expect(degraded()).toHaveLength(1)
  })

  it('with no common commit the plan line is still checked against the branch', async () => {
    plan('RM-001 — completes')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    refused(await merge({}, failing('merge-base')), 'roadmap_not_updated', 'still in progress')
    git('checkout', '-q', 'feat/x')
    roadmap(['RM-001', 'done'])
    commit('done')
    git('checkout', '-q', 'integ')
    expect((await merge({}, failing('merge-base'))).status).toBe('merged')
    expect(shown[0]).toContain('could not read documentation/roadmap.md from before this change')
    expect(degraded()).toHaveLength(1)
  })
})

describe('the plan of a branch, and a project in a subfolder', () => {
  it('prefers plan_ over a newer spec_ of one phase', async () => {
    plan('RM-001 — advances')
    put('spec_x-phase-1.md', '# Spec\n\n| Branch | feat/x |\n')
    utimesSync(join(root, 'plan_x.md'), new Date('2026-01-01'), new Date('2026-01-01'))
    expect(planDocOfBranch(root, 'feat/x')).toBe(join(root, 'plan_x.md'))
    expect(planDocOfBranch(root, 'refs/heads/feat/x')).toBe(join(root, 'plan_x.md'))
    expect(planDocOfBranch(root, 'feat/y')).toBeNull()
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    expect((await merge()).status).toBe('merged')
    rmSync(join(root, 'plan_x.md'))
    expect(planDocOfBranch(root, 'feat/x')).toBe(join(root, 'spec_x-phase-1.md'))
  })

  it('reads the roadmap of the project folder, not the one at the root of the repository', async () => {
    put('app/.rsct.json', readFileSync(join(root, '.rsct.json'), 'utf8'))
    put('app/documentation/roadmap.md', `## Items\n\n${item('RM-001', 'done')}`)
    put('app/plan_x.md', '| Branch | feat/x |\n\n## Roadmap item\n\nRM-001 — completes\n')
    commit('app')
    git('checkout', '-q', 'integ')
    expect((await merge({ project_root: join(root, 'app') })).status).toBe('merged')
    expect(shown[0]).toContain('Roadmap: completes RM-001 "Title RM-001", done at this commit.')
  })
})

describe('rebase and squash — whose plan, and which side is new', () => {
  it('rebase checks the current branch', async () => {
    plan('RM-001 — completes')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    put('other.txt', 'y\n')
    commit('integ moves')
    git('checkout', '-q', 'feat/x')
    refused(await rebase('rebase', 'integ'), 'roadmap_not_updated', 'still in progress')
    roadmap(['RM-001', 'done'], ['RM-002', 'planned'], ['RM-003', 'planned'])
    commit('done')
    expect((await rebase('rebase', 'integ')).status).toBe('rebased')
    expect(shown[0]).toContain('Roadmap: completes RM-001')
    expect(shown[0]).toContain('RM-003 "Title RM-003": done → planned')
  })

  it('squash checks the branch that comes in, not the current one', async () => {
    plan('RM-001 — completes')
    plan(null, 'integ', 'plan_integ.md')
    put('work.txt', 'x\n')
    commit('work')
    git('checkout', '-q', 'integ')
    refused(await rebase('squash', 'feat/x'), 'roadmap_not_updated', 'still in progress')
    git('checkout', '-q', 'feat/x')
    roadmap(['RM-001', 'done'], ['RM-002', 'planned'], ['RM-003', 'done'])
    commit('done')
    git('checkout', '-q', 'integ')
    expect((await rebase('squash', 'feat/x')).status).toBe('squashed')
    expect(shown[0]).toContain('Roadmap: completes RM-001 "Title RM-001", done at this commit.')
  })
})

describe('push', () => {
  beforeEach(() => {
    execFileSync('git', ['init', '-q', '--bare', '--template=', join(base, 'remote.git')], { stdio: 'ignore' })
    git('remote', 'add', 'origin', join(base, 'remote.git'))
    git('checkout', '-q', '-b', 'main', 'integ')
    git('push', '-q', '-u', 'origin', 'main')
    git('checkout', '-q', 'feat/x')
  })

  it('to a protected branch: refuses like a merge, on the plan of the branch being sent', async () => {
    plan('RM-001 — completes')
    put('work.txt', 'x\n')
    commit('work')
    refused(await push('feat/x:main'), 'roadmap_not_updated', 'still in progress')
    refused(await push('HEAD:main'), 'roadmap_not_updated', 'still in progress')
    roadmap(['RM-001', 'done'], ['RM-002', 'planned'], ['RM-003', 'planned'])
    commit('done')
    expect((await push('feat/x:main')).status).toBe('pushed')
    expect(shown[0]).toContain('Roadmap: completes RM-001')
    expect(shown[0]).toContain('RM-003 "Title RM-003": done → planned')
    expect(degraded()).toEqual([])
  })

  it('of a feature branch: never refuses, shows what is not settled, records nothing', async () => {
    plan('RM-001 — completes')
    put('work.txt', 'x\n')
    commit('work')
    expect((await push('feat/x')).status).toBe('pushed')
    expect(shown[0]).toContain('⚠ Roadmap: the plan completes RM-001, still in progress at ')
    expect(shown[0]).toContain('before the pull request is merged')

    plan(null)
    expect((await push('feat/x')).status).toBe('pushed')
    expect(shown[1]).toContain('⚠ Roadmap: plan_x.md has no "## Roadmap item" section')

    plan(`outside the roadmap: ${REASON}`)
    expect((await push('feat/x')).status).toBe('pushed')
    expect(shown[2]).toContain('OUTSIDE the roadmap')
    expect(shown[2]).toContain(REASON)

    roadmap(['RM-001', 'done'])
    commit('done')
    plan('RM-001 — completes')
    expect((await push('feat/x')).status).toBe('pushed')
    expect(shown[3]).toContain('Roadmap: completes RM-001 "Title RM-001", done at this commit.')
    expect(degraded()).toEqual([])
  })

  it('says nothing for a feature branch with no plan, a tag, or a branch being deleted', async () => {
    put('work.txt', 'x\n')
    commit('work')
    expect((await push('feat/x')).status).toBe('pushed')
    plan('RM-001 — completes')
    expect((await push('feat/x:refs/tags/v1')).status).toBe('pushed')
    expect((await push(':feat/x')).status).toBe('pushed')
    expect(shown).toHaveLength(3)
    for (const text of shown) expect(text).not.toContain('Roadmap')
  })
})
