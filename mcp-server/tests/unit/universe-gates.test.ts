import { join } from 'node:path'
import { mkdirSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultGitExecutor, listCommitPaths } from '../../src/lib/git.js'
import type { UniverseFetcher } from '../../src/lib/universe-sync.js'
import { planAuthorizeHandler } from '../../src/tools/plan-authorize.js'
import { requestCommitHandler, type RequestCommitOutput } from '../../src/tools/request-commit.js'
import { requestMergeHandler, type RequestMergeOutput } from '../../src/tools/request-merge.js'
import { requestPushHandler, type RequestPushOutput } from '../../src/tools/request-push.js'
import { NOW, ORDERS, answering, approval, commitAll, contracts, dropLab, events, git, makeLab, mateSends, projectConfig, put, sync, type Lab } from './universe-fixture.js'

let lab: Lab

beforeEach(async () => {
  lab = makeLab()
  const remote = join(lab.base, 'app.git')
  mkdirSync(remote)
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  git(lab.project, 'remote', 'add', 'origin', remote)
  git(lab.project, 'push', '-q', 'origin', 'main')
  git(lab.project, 'checkout', '-q', '-b', 'feat/x')
  await sync(lab, true)
  lab.shown.length = 0
})
afterEach(() => dropLab(lab))

const offline: UniverseFetcher = () => ({ ok: false, timedOut: false, stderr: 'fatal: Could not resolve host: x' })
const inner = (universeFetcher?: UniverseFetcher) => ({ now: NOW, promptFn: answering(lab), ...(universeFetcher !== undefined && { universeFetcher }) })
const commit = async (universeFetcher?: UniverseFetcher, extra: Record<string, unknown> = { dev_approval: approval('commit') }): Promise<RequestCommitOutput> => {
  git(lab.project, 'add', '-A')
  return (await requestCommitHandler({ project_root: lab.project, message: 'docs: notes', ...extra }, inner(universeFetcher))) as RequestCommitOutput
}
const push = async (universeFetcher?: UniverseFetcher, extra: Record<string, unknown> = {}): Promise<RequestPushOutput> =>
  (await requestPushHandler({ project_root: lab.project, branch: 'feat/x', dev_approval: approval('push'), ...extra }, inner(universeFetcher))) as RequestPushOutput
const merge = async (universeFetcher?: UniverseFetcher): Promise<RequestMergeOutput> =>
  (await requestMergeHandler(
    {
      project_root: lab.project,
      source_branch: 'feat/x',
      dev_approval: approval('merge', { override_protected_branch: { reason: 'the fixture merges into main' } }),
      pre_merge_ack: { plan_complete: true, adr_confirmed: true, issues_resolved: true, hygiene_swept: true, note: 'swept for the universe tests', files_swept: ['api/notes.md', 'other.md'] },
    },
    inner(universeFetcher),
  )) as RequestMergeOutput
const work = (path = 'api/notes.md'): void => {
  put(lab.project, path, `${path}\n`)
  commitAll(lab.project, 'work')
}

describe('rsct_request_commit', () => {
  it('stops on a contract a teammate sent a moment ago', async () => {
    mateSends(lab, [ORDERS])
    put(lab.project, 'api/notes.md', 'x\n')
    const out = await commit()
    expect({ status: out.status, kind: out.reject_kind }).toEqual({ status: 'rejected', kind: 'contract_surface' })
  })

  it('goes on when the universe cannot be reached, and says so in the dialog, the hints and the log', async () => {
    put(lab.project, 'other.md', 'x\n')
    const out = await commit(offline)
    expect(out.status).toBe('committed')
    const line = `was NOT synced: its remote could not be reached (fatal: Could not resolve host: x); last good sync ${NOW.toISOString()}`
    expect(lab.shown[0]).toContain(line)
    expect(out.hints.join('\n')).toContain(line)
    expect(events(lab, 'request_commit.committed')[0]!.universe_sync).toEqual([expect.objectContaining({ status: 'not_synced', failure: 'offline' })])
  })

  it('says nothing about the sync when it worked', async () => {
    put(lab.project, 'other.md', 'x\n')
    expect((await commit()).status).toBe('committed')
    expect(lab.shown[0]).not.toContain('NOT synced')
  })

  it('a batch token commit, which shows no dialog, still says it in the hints', async () => {
    put(lab.project, 'first.md', 'x\n')
    expect((await commit()).status).toBe('committed')
    const table = ['## Phases', '', '| Phase | Goal |', '|---|---|', '| 1 | model |', '| 2 | api |', ''].join('\n')
    put(lab.project, 'plan_t.md', `# Plan\n\n| Status | in progress |\n| Branch | feat/x |\n\n${table}`)
    put(lab.project, 'second.md', 'x\n')
    const minted = await planAuthorizeHandler({ project_root: lab.project, dev_approval: approval('plan_authorize') }, { now: NOW, promptFn: answering(lab) })
    expect(minted.status).toBe('authorized')
    lab.shown.length = 0
    const out = await commit(offline, {})
    expect({ status: out.status, via: out.authorized_via }).toEqual({ status: 'committed', via: 'plan_token' })
    expect(lab.shown).toEqual([])
    expect(out.hints.join('\n')).toContain('was NOT synced')
  })
})

describe('rsct_request_push and rsct_request_merge', () => {
  it('are refused with no dialog when the universe cannot be reached', async () => {
    work('other.md')
    const pushed = await push(offline)
    expect({ status: pushed.status, kind: pushed.reject_kind }).toEqual({ status: 'rejected', kind: 'universe_not_synced' })
    expect(pushed.reason).toContain('Nothing was pushed and no dialog was shown')
    git(lab.project, 'checkout', '-q', 'main')
    const merged = await merge(offline)
    expect({ status: merged.status, kind: merged.reject_kind }).toEqual({ status: 'rejected', kind: 'universe_not_synced' })
    expect(merged.reason).toContain('Nothing was merged and no dialog was shown')
    expect(lab.shown).toEqual([])
  })

  it('show the contract that arrived after the commit, and add no refusal for it', async () => {
    work()
    mateSends(lab, [ORDERS])
    expect((await push()).status).toBe('pushed')
    expect(lab.shown[0]).toContain('This push carries changes to contract surface "orders-api"; declared consumers: "web"')
    git(lab.project, 'checkout', '-q', 'main')
    const merged = await merge()
    expect(merged.reason).toBeNull()
    expect(merged.status).toBe('merged')
    expect(lab.shown[1]).toContain('This merge carries changes to contract surface "orders-api"')
  })

  it('say nothing about contracts when the change touches none', async () => {
    work('other.md')
    mateSends(lab, [ORDERS])
    expect((await push()).status).toBe('pushed')
    expect(lab.shown[0]).not.toContain('contract surface')
    expect(lab.shown[0]).not.toContain('first record')
  })

  it('say that the contract gate is inactive where no universe is found, as the commit does', async () => {
    projectConfig(lab, { universe: { local: '../universe' } })
    work('other.md')
    const worktree = join(lab.project, 'trees', 'x')
    git(lab.project, 'worktree', 'add', '-q', '-b', 'feat/y', worktree)
    expect((await push(undefined, { project_root: worktree, branch: 'feat/y' })).status).toBe('pushed')
    expect(lab.shown[0]).toContain('The contract gate is inactive')
  })

  it('do not wait for a universe the project left, and their dialogs say it was not synced', async () => {
    put(lab.project, 'first.md', 'x\n')
    expect((await commit()).status).toBe('committed')
    const next = join(lab.base, 'next')
    git(lab.base, 'clone', '-q', lab.remote, next)
    projectConfig(lab, { universe: { local: next } })
    expect((await commit()).status).toBe('committed')
    await sync(lab, true)
    const left: UniverseFetcher = (top) => ({ ok: top.endsWith('next'), timedOut: false, stderr: 'fatal: gone' })
    const line = 'Push and merge do not wait for it.'
    lab.shown.length = 0
    expect((await push(left)).status).toBe('pushed')
    expect(lab.shown[0]).toContain(line)
    git(lab.project, 'branch', '-q', '-f', 'main', 'feat/x')
    work('other.md')
    git(lab.project, 'checkout', '-q', 'main')
    expect((await merge(left)).status).toBe('merged')
    expect(lab.shown[1]).toContain(line)
  })

  it('do not wait in a project whose contract gate is off', async () => {
    projectConfig(lab, { topology: { mode: 'mono' } })
    work('other.md')
    git(lab.project, 'push', '-q', 'origin', 'HEAD:main')
    expect((await push(offline)).status).toBe('pushed')
    expect(lab.shown[0]).not.toContain('contract gate')
  })
})

describe('rsct_request_push never sends the universe', () => {
  it('nor when its marker was deleted from the folder, or is only in the commit sent', async () => {
    put(lab.universe, '.git/info/exclude', '.rsct/\n')
    git(lab.universe, 'checkout', '-q', '-b', 'draft')
    const marked = commitAll(lab.universe, 'never sent')
    rmSync(join(lab.universe, '.universe.json'))
    expect((await push(undefined, { project_root: lab.universe, branch: 'draft' })).reject_kind).toBe('universe_push')
    commitAll(lab.universe, 'delete the marker')
    git(lab.universe, 'branch', 'sent', marked)
    expect((await push(undefined, { project_root: lab.universe, branch: 'sent' })).reject_kind).toBe('universe_push')
    git(lab.universe, 'branch', 'bare-of-it')
    git(lab.universe, 'checkout', '-q', 'sent')
    rmSync(join(lab.universe, '.universe.json'))
    expect((await push(undefined, { project_root: lab.universe, branch: 'bare-of-it' })).reject_kind).toBe('universe_push')
    expect(lab.shown).toEqual([])
  })

  it('nor when its marker was never committed', async () => {
    const fresh = join(lab.base, 'fresh')
    mkdirSync(fresh)
    git(fresh, 'init', '-q', '-b', 'draft')
    git(fresh, 'remote', 'add', 'origin', join(lab.base, 'app.git'))
    commitAll(fresh, 'first')
    put(fresh, '.universe.json', '{"name":"acme"}')
    expect((await push(undefined, { project_root: fresh, branch: 'draft' })).reject_kind).toBe('universe_push')
  })

  it('from the universe folder, from a folder inside it, and from a project whose remote is the universe', async () => {
    contracts(lab.universe, [ORDERS])
    commitAll(lab.universe, 'declare orders')
    const refused = (out: RequestPushOutput): void => {
      expect({ status: out.status, kind: out.reject_kind }).toEqual({ status: 'rejected', kind: 'universe_push' })
      expect(out.reason).toContain('the agent never sends it')
    }
    const override = { dev_approval: approval('push', { override_protected_branch: { reason: 'the fixture tries main' } }) }
    refused(await push(undefined, { project_root: lab.universe, branch: 'draft:draft', ...override }))
    put(lab.universe, 'applications/api/.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'api', org: 'acme' } }))
    refused(await push(undefined, { project_root: join(lab.universe, 'applications', 'api'), branch: 'draft:draft', ...override }))
    git(lab.project, 'remote', 'set-url', 'origin', lab.remote)
    work('other.md')
    refused(await push())
    for (const folder of [lab.project, lab.universe]) git(folder, 'remote', 'set-url', 'origin', `${lab.remote} `)
    refused(await push())
    expect(lab.shown).toEqual([])
  })

  it('a project that moved the universe into its own repository is pushed once the developer approves that', async () => {
    put(lab.project, 'uni/.universe.json', '{"name":"acme"}')
    projectConfig(lab, { universe: { local: 'uni' } })
    work('other.md')
    const waiting = await push()
    expect(waiting.reject_kind).toBe('universe_not_synced')
    expect(waiting.reason).toContain('no .rsct.json leads to it now')
    await sync(lab, true)
    expect((await push()).status).toBe('pushed')
  })
})

it('a universe inside the project repository is not taken for another one in a linked worktree', async () => {
  put(lab.project, 'uni/.universe.json', '{"name":"acme"}')
  projectConfig(lab, { universe: { local: join(lab.project, 'uni') } })
  work('other.md')
  await sync(lab, true)
  const worktree = join(lab.base, 'worktree')
  git(lab.project, 'worktree', 'add', '-q', '-b', 'feat/y', worktree)
  put(worktree, 'more.md', 'x\n')
  commitAll(worktree, 'more')
  const out = await push(undefined, { project_root: worktree, branch: 'feat/y' })
  expect({ status: out.status, reason: out.reason }).toEqual({ status: 'pushed', reason: null })
})

describe('listCommitPaths', () => {
  const paths = (): string[] => listCommitPaths(lab.project, { tips: ['HEAD'], exclude: ['main'] }, defaultGitExecutor)!.sort()

  it('lists what each commit touches, also a file a later commit puts back, a deletion and a name with spaces', () => {
    work('api/a b.md')
    git(lab.project, 'rm', '-q', 'api/a b.md')
    commitAll(lab.project, 'remove')
    work('ção.md')
    expect(paths()).toEqual(['api/a b.md', 'ção.md'])
  })

  it('lists what a merge commit changed by itself, and not what the other side brought', () => {
    put(lab.project, 'both.md', 'one\n')
    commitAll(lab.project, 'one')
    git(lab.project, 'checkout', '-q', 'main')
    put(lab.project, 'both.md', 'two\n')
    put(lab.project, 'theirs.md', 'two\n')
    commitAll(lab.project, 'two')
    git(lab.project, 'checkout', '-q', 'feat/x')
    expect(() => git(lab.project, 'merge', '-q', 'main')).toThrow()
    put(lab.project, 'both.md', 'three\n')
    put(lab.project, 'only-in-the-merge.md', 'three\n')
    commitAll(lab.project, 'merged')
    expect(paths()).toEqual(['both.md', 'only-in-the-merge.md'])
  })

  it('lists the first commit even when the repository hides it from its log', () => {
    git(lab.project, 'config', 'log.showRoot', 'false')
    expect(listCommitPaths(lab.project, { tips: ['main'], exclude: [] }, defaultGitExecutor)!.sort()).toEqual(['.gitignore', '.rsct.json'])
  })

  it('is null when git cannot list the commits', () => {
    expect(listCommitPaths(lab.project, { tips: ['missing'], exclude: [] }, defaultGitExecutor)).toBeNull()
  })
})
