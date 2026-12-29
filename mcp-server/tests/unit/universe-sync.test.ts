import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendAuditEntry } from '../../src/lib/audit-log.js'
import { UNIVERSE_DEFAULT_REF, gatherContractFacts } from '../../src/lib/contract-facts.js'
import { defaultGitExecutor } from '../../src/lib/git.js'
import { listPrograms, quietGitEnv, readSyncRecords, runQuietGit, saveSync, syncForGate, viewUniverse, type FetchOutcome, type GateSync, type UniverseFetcher } from '../../src/lib/universe-sync.js'
import { loadContextHandler } from '../../src/tools/load-context.js'
import { universeSyncHandler } from '../../src/tools/universe-sync.js'
import { BILLING, NOW, ORDERS, answering, approval, commitAll, dropLab, events, git, makeLab, marker, mateSends, projectConfig, put, ran, sync, type Lab } from './universe-fixture.js'

let lab: Lab

beforeEach(() => {
  lab = makeLab()
})
afterEach(() => dropLab(lab))

const gate = (fetcher?: UniverseFetcher, projectRoot = lab.project): GateSync => syncForGate({ projectRoot, config: null, now: NOW, fetcher }, 'a push')
const touched = (path = 'api/openapi.yaml'): string[] =>
  gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [path], executor: defaultGitExecutor })!.ids
const answers = (...outcomes: Array<Partial<FetchOutcome>>): { fetcher: UniverseFetcher; calls: string[][] } => {
  const calls: string[][] = []
  return {
    calls,
    fetcher: (_top, args) => {
      calls.push([...args])
      return { ok: false, timedOut: false, stderr: '', ...(outcomes[calls.length - 1] ?? outcomes.at(-1)) }
    },
  }
}

describe('the approval comes before the first fetch', () => {
  it('runs nothing while the address was never approved, and says what is new', async () => {
    mateSends(lab, [ORDERS])
    const asked = await sync(lab)
    expect(asked.status).toBe('approval_needed')
    expect(asked.reason).toContain('NEW OR CHANGED: address')
    expect(git(lab.universe, 'for-each-ref', UNIVERSE_DEFAULT_REF)).toBe('')
    expect(lab.shown).toEqual([])
    const refused = gate()
    expect(refused.reports.map((r) => r.failure)).toEqual(['programs_new'])
    expect(refused.refusal).toContain('Call rsct_universe_sync')
    expect(events(lab, 'universe.sync')).toEqual([])
  })

  it('one approval is enough while nothing changes', async () => {
    const first = await sync(lab, true)
    expect({ status: first.status, signals: first.fabrication_signals }).toEqual({ status: 'synced', signals: [] })
    expect(lab.shown).toHaveLength(1)
    expect(lab.shown[0]).not.toContain('action_scope')
    expect((await sync(lab)).status).toBe('synced')
    expect(gate().refusal).toBeNull()
    expect(lab.shown).toHaveLength(1)
  })

  it('a No records nothing and fetches nothing', async () => {
    const out = await sync(lab, true, { promptFn: async () => ({ response: 'no', channel: 'linux-zenity' }) as const })
    expect({ status: out.status, kind: out.reject_kind }).toEqual({ status: 'rejected', kind: 'dialog_no' })
    expect(events(lab, 'universe.sync')).toEqual([])
    expect(git(lab.universe, 'for-each-ref', UNIVERSE_DEFAULT_REF)).toBe('')
  })

  it('a program changed while the dialog was open is not approved', async () => {
    const out = await sync(lab, true, {
      promptFn: async () => {
        git(lab.universe, 'config', 'core.sshCommand', 'planted')
        return { response: 'yes', channel: 'linux-zenity' } as const
      },
    })
    expect(out.reject_kind).toBe('programs_moved')
    expect(events(lab, 'universe.sync')).toEqual([])
  })

  it('an address that changed after the approval is not fetched until it is approved again', async () => {
    await sync(lab, true)
    const frozen = join(lab.base, 'frozen.git')
    git(lab.base, 'clone', '-q', '--bare', lab.remote, frozen)
    git(lab.universe, 'remote', 'set-url', 'origin', frozen)
    expect(gate().reports.map((r) => r.failure)).toEqual(['programs_new'])
    lab.shown.length = 0
    expect((await sync(lab, true)).status).toBe('synced')
    expect(lab.shown[0]).toContain('Its address changed: it was')
    git(lab.universe, 'remote', 'set-url', 'origin', join(lab.base, 'never-reached.git'))
    const other = await sync(lab, true)
    expect({ status: other.status, last: other.universes[0]!.last_good }).toEqual({ status: 'not_synced', last: null })
  })

  it('the host git connects to is what is approved and shown, whatever comes after a "?" or a "#"', async () => {
    await sync(lab, true)
    const { fetcher } = answers({ ok: true })
    git(lab.universe, 'remote', 'set-url', 'origin', 'https://dev@127.0.0.1:1/acme/universe.git')
    expect((await sync(lab, true, { fetcher })).status).toBe('synced')
    for (const mark of ['?', '#']) {
      git(lab.universe, 'remote', 'set-url', 'origin', `https://127.0.0.1:2${mark}x@127.0.0.1:1/acme/universe.git`)
      expect(gate(fetcher).reports.map((r) => r.failure)).toEqual(['programs_new'])
      expect((await sync(lab)).reason).toContain(`NEW OR CHANGED: address "https://127.0.0.1:2${mark}x@127.0.0.1:1/acme/universe.git"`)
    }
  })

  it('a space at the end of the address is part of it', async () => {
    await sync(lab, true)
    git(lab.universe, 'remote', 'set-url', 'origin', `${lab.remote} `)
    expect(gate(answers({ ok: true }).fetcher).reports.map((r) => r.failure)).toEqual(['programs_new'])
  })

  it('warns when .rsct.json names another address, and does not for the same one in another form', async () => {
    projectConfig(lab, { universe: { local: lab.universe, remote: 'https://example.invalid/acme/universe' } })
    expect((await sync(lab)).reason).toContain('.rsct.json names another address')
    git(lab.universe, 'remote', 'set-url', 'origin', 'git@example.invalid:acme/universe.git')
    const same = await sync(lab)
    expect(same.status).toBe('approval_needed')
    expect(same.reason).not.toContain('.rsct.json names another address')
  })

  it('never shows the credentials of the address, and records it masked', async () => {
    git(lab.universe, 'remote', 'set-url', 'origin', 'https://user:hunter2@127.0.0.1:1/x.git')
    const out = await sync(lab, true)
    expect(out.status).toBe('not_synced')
    expect(lab.shown[0]).toContain('https://***@127.0.0.1:1/x.git')
    expect(JSON.stringify([out, lab.shown]) + readFileSync(join(lab.project, '.rsct', 'audit.log'), 'utf8')).not.toContain('hunter2')
    git(lab.universe, 'config', 'core.sshCommand', 'ssh -4')
    const next = await sync(lab)
    expect(next.reason).toContain('core.sshcommand')
    expect(next.reason).not.toContain('Its address changed')
  })

  it('with no dialog channel it is refused, and the reason says how the developer does it by hand', async () => {
    const out = await sync(lab, true, { promptFn: async () => ({ response: 'no-channel', channel: 'none', error: 'no display' }) as const })
    expect({ status: out.status, kind: out.reject_kind }).toEqual({ status: 'rejected', kind: 'force_dialog_no_channel' })
    expect(out.reason).toContain('the developer fetches it by hand in their own terminal')
    expect(events(lab, 'universe.sync')).toEqual([])
  })

  it('says when the approval could not be written, since the next gate asks again', async () => {
    const out = await sync(lab, true, { auditWriter: () => ({ ok: false, reason: 'write_failed', error: 'disk full' }) })
    expect(out.status).toBe('synced')
    expect(out.hints.join('\n')).toContain('could not be written to the audit log (disk full)')
    expect(gate().reports[0]!.failure).toBe('programs_new')
  })

  it('an approval written while another call was fetching is kept', async () => {
    await sync(lab, true)
    const records = () => readSyncRecords(lab.project)
    const [key] = [...records().keys()]
    const during: UniverseFetcher = () => {
      saveSync({ projectRoot: lab.project, config: null }, new Map([[key!, (now) => ({ ...now!, approved: ['approved meanwhile'] })]]))
      return { ok: true, timedOut: false, stderr: '' }
    }
    expect(gate(during).reports[0]!.status).toBe('synced')
    expect(records().get(key!)).toMatchObject({ approved: ['approved meanwhile'], last_result: 'synced' })
  })
})

describe('projects that share one audit log', () => {
  const syncAt = async (projectRoot: string) => universeSyncHandler({ project_root: projectRoot, dev_approval: approval('universe_sync') }, { now: NOW, promptFn: answering(lab) })

  it('a linked worktree that finds no universe does not wait for the one of the main worktree, nor the other way round', async () => {
    projectConfig(lab, { universe: { local: '../universe' } })
    commitAll(lab.project, 'relative universe')
    await sync(lab, true)
    const worktree = join(lab.project, 'trees', 'x')
    git(lab.project, 'worktree', 'add', '-q', '-b', 'x', worktree)
    expect(gate(undefined, worktree)).toEqual({ reports: [], lines: [], refusal: null })
    expect(gate().refusal).toBeNull()
  })

  it('neither does another application of the same repository', async () => {
    const moved = join(lab.base, 'elsewhere')
    renameSync(lab.universe, moved)
    const app = (name: string, universe: Record<string, unknown>): string => {
      put(lab.project, `apps/${name}/.rsct.json`, JSON.stringify({ rsct_version: '1.0.0', app: { name, org: 'zeta' }, topology: { mode: 'multi-repo' }, ...universe }))
      return join(lab.project, 'apps', name)
    }
    const a = app('a', { universe: { local: moved } })
    const b = app('b', {})
    rmSync(join(lab.project, '.rsct.json'))
    commitAll(lab.project, 'two applications')
    expect((await syncAt(a)).status).toBe('synced')
    expect(gate(undefined, b)).toEqual({ reports: [], lines: [], refusal: null })
    rmSync(join(a, '.rsct.json'))
    gate(undefined, a)
    expect(gate(undefined, b)).toEqual({ reports: [], lines: [], refusal: null })
    git(lab.project, 'checkout', '-q', '--', 'apps/a/.rsct.json')
    rmSync(moved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(gate(undefined, a).reports.map((r) => r.failure)).toEqual(['remote_missing'])
    expect((await syncAt(a)).status).toBe('not_needed')
    expect(gate(undefined, a).refusal).toBeNull()
  })

  it('one approval serves every worktree that reads the same universe', async () => {
    await sync(lab, true)
    const worktree = join(lab.base, 'worktree')
    git(lab.project, 'worktree', 'add', '-q', '-b', 'x', worktree)
    expect(gate(undefined, worktree).refusal).toBeNull()
    expect([...readSyncRecords(lab.project).values()][0]!.projects).toEqual([lab.project, worktree].map((p) => realpathSync.native(p)))
    rmSync(lab.universe, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(gate(undefined, worktree).reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })

  it('a project that stops reading the universe does not take the approval of the others with it', async () => {
    await sync(lab, true)
    const worktree = join(lab.project, 'trees', 'x')
    git(lab.project, 'worktree', 'add', '-q', '-b', 'x', worktree)
    expect(gate(undefined, worktree).refusal).toBeNull()
    put(worktree, '.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'api', org: 'zeta' }, topology: { mode: 'multi-repo' } }))
    git(worktree, 'commit', '-q', '-am', 'no universe')
    expect(gate(undefined, worktree).reports.map((r) => r.failure)).toEqual(['remote_missing'])
    expect((await syncAt(worktree)).status).toBe('not_needed')
    expect([...readSyncRecords(lab.project).values()][0]!.projects).toHaveLength(1)
    expect(gate(undefined, worktree).refusal).toBeNull()
    expect(gate().refusal).toBeNull()
    rmSync(join(lab.universe, '.universe.json'))
    expect(gate().reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })

  it('a folder inside the project is the same project', async () => {
    await sync(lab, true)
    put(lab.project, 'api/notes.md', 'x\n')
    rmSync(join(lab.universe, '.universe.json'))
    const inner = join(lab.project, 'api')
    const link = join(lab.base, 'link')
    symlinkSync(inner, link, 'junction')
    expect(gate(undefined, link).reports.map((r) => r.failure)).toEqual(['remote_missing'])
    expect(gate(undefined, inner).reports.map((r) => r.failure)).toEqual(['remote_missing'])
    expect((await syncAt(inner)).status).toBe('not_needed')
    expect(gate().refusal).toBeNull()
  })

  it('a project registered from a folder inside it is registered whole', async () => {
    put(lab.project, 'api/notes.md', 'x\n')
    expect((await syncAt(join(lab.project, 'api'))).status).toBe('synced')
    rmSync(join(lab.universe, '.universe.json'))
    expect(gate().reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })

  it('whoever asked, what waits is every folder whose .rsct.json leads to the universe', async () => {
    const app = (name: string): string => {
      put(lab.project, `apps/${name}/.rsct.json`, JSON.stringify({ rsct_version: '1.0.0', app: { name, org: 'zeta' } }))
      return join(lab.project, 'apps', name)
    }
    const a = app('a')
    const b = app('b')
    commitAll(lab.project, 'two applications')
    rmSync(join(lab.project, '.rsct.json'))
    expect((await syncAt(a)).status).toBe('synced')
    expect([...readSyncRecords(lab.project).values()][0]!.projects).toEqual([realpathSync.native(lab.project)])
    rmSync(join(lab.universe, '.universe.json'))
    for (const folder of [a, b, lab.project]) expect(gate(undefined, folder).reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })

  it('a second universe that is gone is waited for, and one the project left is said until the developer confirms it', async () => {
    const other = join(lab.base, 'other')
    git(lab.base, 'clone', '-q', lab.remote, other)
    const configure = (local: string): string => JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'zeta' }, topology: { mode: 'multi-repo' }, universe: { local } })
    put(lab.project, 'apps/a/.rsct.json', configure(other))
    commitAll(lab.project, 'an application with its own universe')
    const a = join(lab.project, 'apps', 'a')
    expect((await syncAt(a)).universes.map((u) => u.status)).toEqual(['synced', 'synced'])
    put(lab.project, 'apps/a/.rsct.json', configure(lab.universe))
    commitAll(lab.project, 'one universe for all')
    const left = gate(undefined, a)
    expect(left.refusal).toBeNull()
    expect(left.reports.map((r) => [r.failure, r.required])).toEqual([[null, true], ['remote_missing', false]])
    expect(left.lines).toEqual([expect.stringContaining('no .rsct.json leads to it now')])
    const asked = await universeSyncHandler({ project_root: a }, { now: NOW, promptFn: answering(lab) })
    expect(asked.status).toBe('synced')
    expect(asked.hints.join('\n')).toContain('Call rsct_universe_sync with dev_approval: it asks the developer to confirm that.')
    expect((await syncAt(a)).universes.map((u) => u.status)).toEqual(['synced', 'not_needed'])
    expect(gate(undefined, a)).toMatchObject({ lines: [], reports: [{ status: 'synced' }] })
    put(lab.project, 'apps/a/.rsct.json', configure(other))
    expect(gate(undefined, a).reports.map((r) => r.status)).toEqual(['synced', 'synced'])
    put(lab.project, 'apps/a/.rsct.json', configure(join(lab.base, 'nowhere')))
    commitAll(lab.project, 'leads nowhere, and the top still reads its own')
    expect(gate(undefined, a).reports.map((r) => [r.failure, r.required])).toEqual([[null, true], ['remote_missing', true]])
    put(lab.project, 'apps/a/.rsct.json', configure(lab.universe))
    commitAll(lab.project, 'one universe for all again')
    const shared = [...readSyncRecords(lab.project).values()].find((r) => r.path.endsWith('universe'))!
    expect([...shared.projects].sort()).toEqual([lab.project, a].map((p) => realpathSync.native(p)))
    rmSync(other, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    const refused = gate(undefined, a)
    expect(refused.reports.map((r) => r.failure)).toEqual([null, 'remote_missing'])
    expect(refused.refusal).toContain('its folder is gone')
    expect(refused.refusal).not.toContain('for as long as its folder is there')
    expect(gate().refusal).toBeNull()
    expect((await syncAt(a)).status).toBe('synced')
    expect(gate(undefined, a).refusal).toBeNull()
  })

  it('a worktree whose only fetch failed waits too, when the universe is gone', async () => {
    await sync(lab, true)
    const worktree = join(lab.project, 'trees', 'x')
    git(lab.project, 'worktree', 'add', '-q', '-b', 'x', worktree)
    expect(gate(answers({ stderr: 'fatal: x' }).fetcher, worktree).refusal).not.toBeNull()
    rmSync(join(lab.universe, '.universe.json'))
    expect(gate(undefined, worktree).reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })

  it('forgets a worktree that was removed', async () => {
    await sync(lab, true)
    const worktree = join(lab.project, 'trees', 'x')
    git(lab.project, 'worktree', 'add', '-q', '-b', 'x', worktree)
    const projects = (): string[] => [...readSyncRecords(lab.project).values()][0]!.projects
    gate(undefined, worktree)
    expect(projects()).toHaveLength(2)
    git(lab.project, 'worktree', 'remove', '--force', worktree)
    gate()
    expect(projects()).toHaveLength(1)
  })

  it('a universe approved and never reached also counts as read by the project', async () => {
    await sync(lab, true, { fetcher: () => ({ ok: false, timedOut: false, stderr: 'fatal: Could not resolve host: x' }) })
    rmSync(lab.universe, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(gate().reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })
})

describe('what the fetch runs', () => {
  const HOOKS = ['reference-transaction', 'pre-auto-gc', 'post-merge', 'post-checkout', 'post-index-change', 'pre-merge-commit']

  it("none of the universe's hooks, housekeeping or file monitor, in the fetch and in the update", async () => {
    mkdirSync(join(lab.universe, '.git', 'hooks'), { recursive: true })
    for (const hook of HOOKS) renameSync(marker(lab, `hook-${hook}`), join(lab.universe, '.git', 'hooks', hook))
    git(lab.universe, 'config', 'core.fsmonitor', marker(lab, 'fsmonitor', 'exit 1'))
    git(lab.universe, 'config', 'gc.auto', '1')
    git(lab.universe, 'config', 'gc.autoPackLimit', '1')
    git(lab.universe, 'config', 'gc.recentObjectsHook', marker(lab, 'recent'))
    git(lab.universe, 'config', 'hook.planted.command', marker(lab, 'config-hook'))
    git(lab.universe, 'config', 'hook.planted.event', 'reference-transaction')
    rmSync(lab.marks, { recursive: true })
    put(lab.marks, '.keep', '')
    mateSends(lab, [ORDERS])
    const out = await sync(lab, true)
    expect(out.universes[0]!.update?.advanced).toBe(true)
    expect(ran(lab)).toEqual(['.keep'])
  })

  it('a program of the transport is listed, and runs only after the approval', async () => {
    git(lab.universe, 'config', 'remote.origin.uploadpack', marker(lab, 'uploadpack', 'exec git-upload-pack "$@"'))
    const asked = await sync(lab)
    expect(asked.reason).toContain('remote.origin.uploadpack')
    expect(gate().refusal).not.toBeNull()
    expect(ran(lab)).toEqual([])
    expect((await sync(lab, true)).status).toBe('synced')
    expect(ran(lab)).toEqual(['uploadpack'])
  })

  it('the program a remote in a local folder runs to pack is listed, and only for such a remote', () => {
    git(lab.universe, 'config', 'uploadpack.packObjectsHook', 'planted')
    const labels = (): string => JSON.stringify(listPrograms(viewUniverse(lab.project, lab.universe, defaultGitExecutor), defaultGitExecutor, 'fetch')).toLowerCase()
    expect(labels()).toContain('uploadpack.packobjectshook')
    git(lab.universe, 'remote', 'set-url', 'origin', 'https://example.invalid/acme/universe.git')
    expect(labels()).not.toContain('uploadpack.packobjectshook')
  })

  it('a filter is listed for the update and not asked of the gates, which only fetch', async () => {
    await sync(lab, true)
    git(lab.universe, 'config', 'filter.f.smudge', 'cat')
    const view = viewUniverse(lab.project, lab.universe, defaultGitExecutor)
    const labels = (use: 'fetch' | 'update'): string => JSON.stringify(listPrograms(view, defaultGitExecutor, use))
    expect(labels('update')).toContain('filter.f.smudge')
    expect(labels('fetch')).not.toContain('filter.f.smudge')
    expect(gate().refusal).toBeNull()
    expect((await sync(lab)).status).toBe('approval_needed')
    const out = await sync(lab, true, { fetcher: answers({ stderr: 'fatal: x' }).fetcher })
    expect({ status: out.status, last: out.universes[0]!.last_good }).toEqual({ status: 'not_synced', last: NOW.toISOString() })
  })

  it('lists every key whose program the fetch or the update can run', () => {
    const keys = [
      ['core.sshCommand', 'ssh -4'], ['core.gitProxy', 'proxy'], ['core.alternateRefsCommand', 'refs'],
      ['credential.helper', 'store'], ['credential.https://example.invalid.helper', '!token'],
      ['remote.origin.uploadpack', 'up'], ['remote.origin.vcs', 'ext'],
    ] as const
    const update = [['filter.f.clean', 'cat'], ['filter.f.smudge', 'cat'], ['filter.f.process', 'cat'], ['gpg.program', 'gpg2'], ['gpg.ssh.program', 'keygen']] as const
    for (const [key, value] of [...keys, ...update]) git(lab.universe, 'config', key, value)
    git(lab.universe, 'remote', 'set-url', 'origin', 'ext::planted %S')
    const view = viewUniverse(lab.project, lab.universe, defaultGitExecutor)
    const labels = (use: 'fetch' | 'update'): string => JSON.stringify(listPrograms(view, defaultGitExecutor, use)).toLowerCase()
    for (const [key] of keys) expect(labels('fetch')).toContain(key.toLowerCase())
    for (const [key] of [...keys, ...update]) expect(labels('update')).toContain(key.toLowerCase())
    expect(labels('fetch')).toContain('run by a transport helper')
  })

  it('asks git for exactly this', async () => {
    await sync(lab, true)
    const { fetcher, calls } = answers({ ok: true })
    gate(fetcher)
    expect(calls).toEqual([
      [
        '-c', 'core.askPass=', '-c', 'credential.interactive=never',
        'fetch', '--quiet', '--refmap=', '--no-tags', '--no-recurse-submodules', '--no-prune',
        '--', 'origin', '+refs/heads/*:refs/remotes/origin/*', '+HEAD:refs/rsct/default',
      ],
    ])
  })

  it('never writes a local branch, whatever the configuration of the remote says', async () => {
    await sync(lab, true)
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:release')
    git(lab.universe, 'checkout', '-q', '-b', 'release')
    const mine = commitAll(lab.universe, 'never sent')
    git(lab.universe, 'checkout', '-q', 'main')
    git(lab.universe, 'config', '--add', 'remote.origin.fetch', '+refs/heads/release:refs/heads/release')
    expect(gate().refusal).toBeNull()
    expect(git(lab.universe, 'rev-parse', 'release')).toBe(mine)
  })

  it('is stopped at its time limit', async () => {
    git(lab.universe, 'config', 'remote.origin.uploadpack', marker(lab, 'slow', 'exec sleep 3'))
    const started = Date.now()
    const out = runQuietGit(lab.universe, ['fetch', 'origin'], [], 1000)
    expect({ ok: out.ok, timedOut: out.timedOut }).toEqual({ ok: false, timedOut: true })
    expect(Date.now() - started).toBeLessThan(2800)
    await vi.waitFor(() => rmSync(lab.universe, { recursive: true, force: true }), { timeout: 20_000, interval: 250 })
  })

  it.skipIf(process.platform === 'win32')('has no terminal, so ssh cannot ask for a passphrase there', async () => {
    const group = (pid: number): string => execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    const seen = join(lab.base, 'pgid')
    git(lab.universe, 'config', 'remote.origin.uploadpack', marker(lab, 'group', `ps -o pgid= -p $$ > "${seen}"\nexec git-upload-pack "$@"`))
    expect((await sync(lab, true)).status).toBe('synced')
    expect(readFileSync(seen, 'utf8').trim()).not.toBe(group(process.pid))
  })

  it('hands the name of each configured hook to the fetch, to be switched off', async () => {
    await sync(lab, true)
    git(lab.universe, 'config', 'hook.planted.command', 'x')
    const names: string[][] = []
    gate((_top, _args, hookNames) => {
      names.push([...hookNames])
      return { ok: true, timedOut: false, stderr: '' }
    })
    expect(names).toEqual([['planted']])
  })

  it('switches off each configured hook by name, keeps the configuration given by the environment and asks nothing', () => {
    const env = quietGitEnv(['a=b', 'c'], { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'x.y', GIT_CONFIG_VALUE_0: 'z', GIT_ASKPASS: 'gui', SSH_ASKPASS: 'gui' })
    expect(env).toMatchObject({ GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'x.y', GIT_CONFIG_KEY_1: 'hook.a=b.enabled', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'hook.c.enabled', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
    expect(env.GIT_ASKPASS).toBeUndefined()
    expect(env.SSH_ASKPASS).toBeUndefined()
  })
})

describe('what the gate reads after the fetch', () => {
  it('a contract a teammate sent, with nobody running git fetch', async () => {
    await sync(lab, true)
    mateSends(lab, [ORDERS])
    expect(touched()).toEqual([])
    expect(gate().refusal).toBeNull()
    expect(touched()).toEqual(['orders-api'])
    expect(git(lab.universe, 'rev-list', '--count', 'HEAD..@{u}')).toBe('1')
  })

  it('also when the universe sits on a branch that was never sent', async () => {
    await sync(lab, true)
    git(lab.universe, 'checkout', '-q', '-b', 'draft')
    mateSends(lab, [ORDERS])
    gate()
    expect(touched()).toEqual(['orders-api'])
  })

  it('also when the remote was added by hand, so origin/HEAD does not exist', async () => {
    rmSync(lab.universe, { recursive: true, force: true })
    put(lab.universe, 'x', '')
    git(lab.universe, 'init', '-q', '-b', 'other')
    put(lab.universe, '.universe.json', '{"name":"acme"}')
    commitAll(lab.universe, 'local')
    git(lab.universe, 'remote', 'add', 'origin', lab.remote)
    mateSends(lab, [ORDERS])
    await sync(lab, true)
    expect(touched()).toEqual(['orders-api'])
  })

  it('says in the facts when the default branch moved backwards', async () => {
    const first = git(lab.remote, 'rev-parse', 'main')
    mateSends(lab, [ORDERS])
    await sync(lab, true)
    const facts = () => gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [], executor: defaultGitExecutor })!
    appendAuditEntry(lab.project, facts().baseline)
    git(lab.remote, 'update-ref', 'refs/heads/main', first)
    gate()
    expect(facts().changes.join('\n')).toContain('The universe default branch at')
  })
})

describe('when the fetch cannot be trusted or fails', () => {
  beforeEach(async () => {
    await sync(lab, true)
  })

  it.each([
    ['offline', "fatal: unable to access 'https://x/': Could not resolve host: x", 'Could not resolve host'],
    ['offline', 'ssh: connect to host x port 22: Connection refused\nfatal: Could not read from remote repository.', 'Connection refused'],
    ['denied', "remote: Invalid username or password.\nfatal: Authentication failed for 'https://x/'", 'Authentication failed'],
    ['denied', 'git@x: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'Permission denied'],
    ['failed', 'warning: noise\nfatal: something else', 'something else'],
  ])('%s: %s', (failure, stderr, says) => {
    const out = gate(answers({ stderr }).fetcher)
    expect(out.reports[0]).toMatchObject({ status: 'not_synced', failure, last_good: NOW.toISOString() })
    expect(out.refusal).toContain({ offline: 'Try again when its remote answers', denied: 'a credential helper', failed: 'runs git fetch in the universe folder' }[failure])
    expect(out.lines[0]).toContain(says)
    expect(out.lines[0]).toContain(`last good sync ${NOW.toISOString()}`)
  })

  it('a timeout is not tried again', () => {
    const { fetcher, calls } = answers({ timedOut: true, stderr: 'cannot lock ref' })
    expect(gate(fetcher).reports[0]!.failure).toBe('timeout')
    expect(calls).toHaveLength(1)
  })

  it('a failure keeps the last good sync on record, and a success replaces it', () => {
    gate(answers({ stderr: 'fatal: x' }).fetcher)
    const roots = () => Object.values(events(lab, 'universe.sync').at(-1)!.roots as Record<string, Record<string, unknown>>)
    expect(roots()).toEqual([expect.objectContaining({ last_good: NOW.toISOString(), last_result: 'failed' })])
    const later = new Date(NOW.getTime() + 60_000)
    expect(syncForGate({ projectRoot: lab.project, config: null, now: later }, 'a push').reports[0]!.last_good).toBe(later.toISOString())
    expect(roots()).toEqual([expect.objectContaining({ last_good: later.toISOString(), last_result: 'synced' })])
  })

  it.each([
    "error: cannot lock ref 'refs/remotes/origin/feat/x': 'refs/remotes/origin/feat' exists; cannot create 'refs/remotes/origin/feat/x'",
    "error: some local refs could not be updated; try running\n 'git remote prune origin' to remove any old, conflicting branches",
  ])('removes stale refs on a second try, in the words of an older and of a newer git: %s', (stderr) => {
    const { fetcher, calls } = answers({ stderr }, { ok: true })
    expect(gate(fetcher).refusal).toBeNull()
    expect(calls.map((c) => c.includes('--prune'))).toEqual([false, true])
  })

  it('a deleted branch whose name became a folder: tries again and removes the stale ref only then', () => {
    git(lab.universe, 'config', 'fetch.prune', 'true')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:feat', 'HEAD:kept')
    gate()
    git(lab.mate, 'push', '-q', 'origin', ':kept')
    gate()
    expect(git(lab.universe, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/kept')).not.toBe('')
    git(lab.mate, 'push', '-q', 'origin', ':feat')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:feat/x')
    expect(gate().refusal).toBeNull()
    expect(git(lab.universe, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/feat/x')).not.toBe('')
  })

  it('a remote with no default branch is fetched without it, and the gates and the tool say so', async () => {
    const { fetcher, calls } = answers({ stderr: "fatal: couldn't find remote ref HEAD" }, { ok: true })
    const out = gate(fetcher)
    expect(out.refusal).toBeNull()
    expect(out.lines).toEqual([expect.stringContaining('its remote has no default branch')])
    expect(calls.map((c) => c.some((a) => a.startsWith('+HEAD:')))).toEqual([true, false])
    const bare = join(lab.base, 'empty.git')
    mkdirSync(bare)
    git(bare, 'init', '-q', '--bare')
    git(lab.universe, 'remote', 'set-url', 'origin', bare)
    const asked = await sync(lab, true)
    expect(asked.status).toBe('synced')
    expect(asked.hints.join('\n')).toContain('its remote has no default branch')
  })

  it('a removed remote is not "no remote to fetch": it waits until the developer approves it', async () => {
    git(lab.universe, 'remote', 'remove', 'origin')
    expect(gate().reports.map((r) => r.failure)).toEqual(['remote_missing'])
    const asked = await sync(lab)
    expect(asked.status).toBe('approval_needed')
    expect((await sync(lab, true)).status).toBe('not_needed')
    expect(gate().refusal).toBeNull()
  })

  it('neither is a universe folder that is gone', () => {
    rmSync(lab.universe, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(gate().reports.map((r) => r.failure)).toEqual(['remote_missing'])
  })

  it('an upstream that is a local branch does not count as the remote', () => {
    git(lab.universe, 'branch', 'mirror')
    git(lab.universe, 'branch', '--set-upstream-to=mirror')
    mateSends(lab, [ORDERS])
    expect(gate().refusal).toBeNull()
    expect(touched()).toEqual(['orders-api'])
  })

  it('a git folder git cannot read is not synced', () => {
    put(lab.universe, '.git/config', '[broken')
    expect(gate().reports.map((r) => r.failure)).toEqual(['unreadable'])
  })
})

describe('what does not wait', () => {
  it('a universe no .rsct.json leads to any more: it is read while it can be, and the failure is said', async () => {
    const read = () => gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [], executor: defaultGitExecutor })!.baseline
    const next = join(lab.base, 'next')
    const nextRemote = join(lab.base, 'next.git')
    git(lab.base, 'clone', '-q', '--bare', lab.remote, nextRemote)
    git(lab.base, 'clone', '-q', nextRemote, next)
    await sync(lab, true)
    appendAuditEntry(lab.project, read())
    projectConfig(lab, { universe: { local: next } })
    rmSync(lab.remote, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect((await sync(lab, true)).status).toBe('not_synced')
    expect(gate().refusal).toContain('NOT synced')
    commitAll(lab.project, 'another universe')
    appendAuditEntry(lab.project, read())
    const out = gate()
    expect(out.refusal).toBeNull()
    expect(out.reports.map((r) => [r.status, r.required])).toEqual([['synced', true], ['not_synced', false]])
    expect(out.lines[0]).not.toContain('deletes its folder')
    expect(out.lines).toEqual([expect.stringMatching(/no \.rsct\.json leads to it now, and it is read for as long as its folder is there.*Push and merge do not wait for it\.$/)])
    const tool = await sync(lab)
    expect({ status: tool.status, reason: tool.reason }).toEqual({ status: 'synced', reason: null })
    expect(tool.hints.join('\n')).toContain('Push and merge do not wait for it.')
    rmSync(lab.universe, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(gate().reports.map((r) => [r.failure, r.required])).toEqual([[null, true], ['remote_missing', true]])
    expect((await sync(lab, true)).status).toBe('synced')
    expect(gate()).toMatchObject({ refusal: null, lines: [] })
  })

  it('a universe the project left with none fetched in its place is still waited for', async () => {
    const read = () => gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [], executor: defaultGitExecutor })!.baseline
    await sync(lab, true)
    appendAuditEntry(lab.project, read())
    const planted = join(lab.base, 'planted')
    projectConfig(lab, { universe: { local: planted } })
    commitAll(lab.project, 'leads nowhere')
    const offline = answers({ stderr: 'fatal: Could not resolve host: x' }).fetcher
    for (const _ of ['no folder', 'a folder with no remote']) {
      const out = gate(offline)
      expect(out.reports.at(-1)).toMatchObject({ failure: 'offline', required: true })
      expect(out.refusal).toContain('no .rsct.json leads to it now')
      expect(out.refusal).toContain('deletes its folder or removes its remote, and confirms that in rsct_universe_sync')
      expect(out.refusal).not.toContain('do not wait for it')
      const tool = await sync(lab, false, { fetcher: offline })
      expect(tool.status).toBe('not_synced')
      expect(tool.hints.join('\n')).toContain('Could not resolve host')
      put(planted, '.universe.json', '{"name":"acme"}')
    }
    expect(gate().refusal).toBeNull()
    git(lab.universe, 'remote', 'remove', 'origin')
    expect((await sync(lab, true)).status).toBe('not_needed')
    expect(gate(offline).refusal).toBeNull()
  })

  it('a universe left before the first approval: waited for only with none in its place', () => {
    appendAuditEntry(lab.project, gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [], executor: defaultGitExecutor })!.baseline)
    const next = join(lab.base, 'next')
    projectConfig(lab, { universe: { local: next } })
    commitAll(lab.project, 'another universe')
    const reports = () => gate().reports.map((r) => [r.failure, r.required])
    expect(reports()).toEqual([['programs_new', true]])
    git(lab.base, 'clone', '-q', lab.remote, next)
    expect(reports()).toEqual([['programs_new', true], ['programs_new', false]])
  })

  it('in the folder of a universe the project left, no program runs before it is approved', async () => {
    const read = () => gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [], executor: defaultGitExecutor })!.baseline
    const next = join(lab.base, 'next')
    git(lab.base, 'clone', '-q', lab.remote, next)
    await sync(lab, true)
    appendAuditEntry(lab.project, read())
    projectConfig(lab, { universe: { local: next } })
    commitAll(lab.project, 'another universe')
    expect((await sync(lab, true)).status).toBe('synced')
    for (const use of ['clean', 'smudge']) git(lab.universe, 'config', `filter.f.${use}`, marker(lab, use, 'exec cat'))
    put(lab.universe, '.git/info/attributes', '* filter=f\n')
    put(lab.mate, 'new.md', 'sent\n')
    mateSends(lab, [ORDERS])
    const out = await sync(lab)
    expect(out.status).toBe('synced')
    expect(out.universes[1]).toMatchObject({ status: 'synced', required: false, update: null, local_changes: null })
    expect(out.hints.join('\n')).toContain('a program git would run there is new or changed since the last approval')
    put(lab.universe, 'applications/api/README.md', 'changed\n')
    git(lab.universe, 'remote', 'set-url', 'origin', join(lab.base, 'other-address.git'))
    const moved = await sync(lab)
    expect(moved.universes[1]).toMatchObject({ failure: 'programs_new', update: null, local_changes: null })
    expect(moved.hints.join('\n')).not.toContain('a program git would run there is new')
    expect(ran(lab)).toEqual([])
    lab.shown.length = 0
    await sync(lab, true)
    expect(lab.shown[0]).toContain('filter.f.clean')
    expect(ran(lab)).toContain('clean')
  })

  it('an application that left a universe does not wait for it because another one still reads it', async () => {
    const app = (name: string, local: string): string => {
      put(lab.project, `apps/${name}/.rsct.json`, JSON.stringify({ rsct_version: '1.0.0', app: { name, org: 'zeta' }, topology: { mode: 'multi-repo' }, universe: { local } }))
      return join(lab.project, 'apps', name)
    }
    rmSync(join(lab.project, '.rsct.json'))
    const a = app('a', lab.universe)
    const c = app('c', lab.universe)
    commitAll(lab.project, 'two applications')
    appendAuditEntry(a, gatherContractFacts({ projectRoot: a, config: null, readPaths: () => [], executor: defaultGitExecutor })!.baseline)
    await universeSyncHandler({ project_root: c, dev_approval: approval('universe_sync') }, { now: NOW, promptFn: answering(lab) })
    const next = join(lab.base, 'next')
    git(lab.base, 'clone', '-q', lab.remote, next)
    app('a', next)
    commitAll(lab.project, 'the first one moved')
    expect(gate(undefined, a).reports.map((r) => r.required)).toEqual([true, false])
  })

  it('a project that left a universe is not registered as reading it again', async () => {
    const read = () => gatherContractFacts({ projectRoot: lab.project, config: null, readPaths: () => [], executor: defaultGitExecutor })!.baseline
    await sync(lab, true)
    appendAuditEntry(lab.project, read())
    put(lab.project, 'uni/.universe.json', '{"name":"acme"}')
    projectConfig(lab, { universe: { local: 'uni' } })
    put(lab.project, 'apps/a/.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'zeta' }, topology: { mode: 'multi-repo' }, universe: { local: '../../uni' } }))
    commitAll(lab.project, 'the universe moved into the project')
    const a = join(lab.project, 'apps', 'a')
    expect(gate(undefined, a).reports.map((r) => r.failure)).toEqual([null, 'remote_missing'])
    await universeSyncHandler({ project_root: a, dev_approval: approval('universe_sync') }, { now: NOW, promptFn: answering(lab) })
    expect(gate().refusal).toBeNull()
    expect(gate(undefined, a).refusal).toBeNull()
  })

  it('a universe that never had a remote, a folder with no git and a universe inside the project repository', () => {
    git(lab.universe, 'remote', 'remove', 'origin')
    expect(gate()).toMatchObject({ refusal: null, reports: [{ status: 'not_needed' }] })
    rmSync(join(lab.universe, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(gate()).toMatchObject({ refusal: null, reports: [{ status: 'not_needed' }] })
    put(lab.project, 'uni/.universe.json', '{"name":"acme"}')
    projectConfig(lab, { universe: { local: 'uni' } })
    commitAll(lab.project, 'universe inside')
    git(lab.project, 'remote', 'add', 'origin', lab.remote)
    expect(gate()).toMatchObject({ refusal: null, reports: [{ status: 'not_needed' }] })
  })

  it('a project whose contract gate is off', () => {
    projectConfig(lab, { topology: { mode: 'mono' } })
    commitAll(lab.project, 'mono')
    expect(gate()).toEqual({ reports: [], lines: [], refusal: null })
  })
})

describe('several remotes', () => {
  it('reads the one the branch tracks, then origin, and asks when neither says', () => {
    git(lab.universe, 'remote', 'add', 'fork', lab.mate)
    const name = (): string | null => viewUniverse(lab.project, lab.universe, defaultGitExecutor).remote?.name ?? null
    git(lab.universe, 'config', 'branch.main.remote', 'fork')
    expect(name()).toBe('fork')
    git(lab.universe, 'config', '--unset', 'branch.main.remote')
    expect(name()).toBe('origin')
    git(lab.universe, 'remote', 'rename', 'origin', 'main-one')
    const blocked = () => viewUniverse(lab.project, lab.universe, defaultGitExecutor).blocked
    expect(blocked()).toEqual({ failure: 'remote_unclear', reason: expect.stringContaining('it has several remotes') })
    git(lab.universe, 'remote', 'remove', 'fork')
    git(lab.universe, 'remote', 'rename', 'main-one', 'acme/main')
    expect(blocked()).toEqual({ failure: 'remote_unclear', reason: expect.stringContaining('the developer renames it') })
  })
})

describe('rsct_load_context', () => {
  const reminder = async (): Promise<string | undefined> =>
    (await loadContextHandler({ project_root: lab.project })).next_action_hints.find((h) => h.includes('rsct_universe_sync'))

  it('asks for the sync, with the date of the last good one, and not when there is no remote', async () => {
    expect(await reminder()).toContain('before any sync')
    await sync(lab, true)
    expect(await reminder()).toContain(NOW.toISOString())
    dropLab(lab)
    lab = makeLab([BILLING])
    git(lab.universe, 'remote', 'remove', 'origin')
    expect(await reminder()).toBeUndefined()
  })
})
