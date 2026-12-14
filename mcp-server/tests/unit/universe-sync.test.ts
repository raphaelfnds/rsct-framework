import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UNIVERSE_DEFAULT_REF, gatherContractFacts } from '../../src/lib/contract-facts.js'
import { defaultGitExecutor } from '../../src/lib/git.js'
import { listPrograms, quietGitEnv, syncForGate, viewUniverse, type FetchOutcome, type GateSync, type UniverseFetcher } from '../../src/lib/universe-sync.js'
import { loadContextHandler } from '../../src/tools/load-context.js'
import { BILLING, NOW, ORDERS, commitAll, dropLab, events, git, makeLab, marker, mateSends, projectConfig, put, ran, sync, type Lab } from './universe-fixture.js'

let lab: Lab

beforeEach(() => {
  lab = makeLab()
})
afterEach(() => dropLab(lab))

const gate = (fetcher?: UniverseFetcher): GateSync => syncForGate({ projectRoot: lab.project, config: null, now: NOW, fetcher }, 'a push')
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
    const out = await sync(lab, true, { promptFn: async () => ({ response: 'no', channel: 'linux' }) as const })
    expect({ status: out.status, kind: out.reject_kind }).toEqual({ status: 'rejected', kind: 'dialog_no' })
    expect(events(lab, 'universe.sync')).toEqual([])
    expect(git(lab.universe, 'for-each-ref', UNIVERSE_DEFAULT_REF)).toBe('')
  })

  it('a program changed while the dialog was open is not approved', async () => {
    const out = await sync(lab, true, {
      promptFn: async () => {
        git(lab.universe, 'config', 'core.sshCommand', 'planted')
        return { response: 'yes', channel: 'linux' } as const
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

  it('a filter is listed for the update and not asked of the gates, which only fetch', async () => {
    await sync(lab, true)
    git(lab.universe, 'config', 'filter.f.smudge', 'cat')
    const view = viewUniverse(lab.project, lab.universe, defaultGitExecutor)
    const labels = (use: 'fetch' | 'update'): string => JSON.stringify(listPrograms(view, defaultGitExecutor, use))
    expect(labels('update')).toContain('filter.f.smudge')
    expect(labels('fetch')).not.toContain('filter.f.smudge')
    expect(gate().refusal).toBeNull()
    expect((await sync(lab)).status).toBe('approval_needed')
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
    const { appendAuditEntry } = await import('../../src/lib/audit-log.js')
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
    expect(out.refusal).toContain('Try again when its remote answers')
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

  it('a deleted branch whose name became a folder: tries again and removes the stale ref only then', () => {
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

  it('a remote with no default branch yet is fetched without it', () => {
    const { fetcher, calls } = answers({ stderr: "fatal: couldn't find remote ref HEAD" }, { ok: true })
    expect(gate(fetcher).refusal).toBeNull()
    expect(calls.map((c) => c.some((a) => a.startsWith('+HEAD:')))).toEqual([true, false])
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
    expect(viewUniverse(lab.project, lab.universe, defaultGitExecutor).blocked?.failure).toBe('remote_unclear')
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
