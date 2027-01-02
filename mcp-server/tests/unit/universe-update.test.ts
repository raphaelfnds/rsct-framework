import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { UniverseSyncEntry } from '../../src/tools/universe-sync.js'
import { anchorFor, clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { BILLING, ORDERS, commitAll, contracts, dropLab, git, makeLab, marker, mateSends, projectConfig, put, ran, sync, type Lab } from './universe-fixture.js'

let lab: Lab

beforeEach(async () => {
  lab = makeLab([ORDERS])
  await sync(lab, true)
})
afterEach(() => dropLab(lab))

const head = (): string => git(lab.universe, 'rev-parse', 'HEAD')
const synced = async (): Promise<UniverseSyncEntry> => {
  const out = await sync(lab)
  expect(out.status).toBe('synced')
  return out.universes[0]!
}
const stays = async (why: string): Promise<UniverseSyncEntry> => {
  const before = head()
  const entry = await synced()
  expect(entry.update).toMatchObject({ advanced: false })
  expect(entry.update!.reason).toContain(why)
  expect(head()).toBe(before)
  return entry
}

describe('the local copy moves forward', () => {
  it('when it is clean and every contract is kept, and says nothing when it is current', async () => {
    const sent = mateSends(lab, [ORDERS, BILLING])
    const entry = await synced()
    expect(entry.update).toMatchObject({ advanced: true, commits_behind: 1, to: sent, reason: null })
    expect(head()).toBe(sent)
    expect(readFileSync(join(lab.universe, 'contracts.json'), 'utf8')).toContain('billing-api')
    expect((await synced()).update).toEqual({ advanced: false, commits_behind: 0, from: null, to: null, reason: null, contracts: [] })
  })

  it('also when the branch is configured to squash what it merges', async () => {
    git(lab.universe, 'config', 'branch.main.mergeOptions', '--squash')
    const sent = mateSends(lab, [ORDERS, BILLING])
    expect((await synced()).update).toMatchObject({ advanced: true, to: sent })
    expect(git(lab.universe, 'status', '--porcelain')).toBe('')
  })
})

describe('the local copy stays', () => {
  it.each([
    ['a contract is dropped', []],
    ['a contract loses a path', [{ ...ORDERS, surface: ['api/v2/**'] }]],
    ['a contract changes its producer', [{ ...ORDERS, producer: 'web' }]],
  ])('%s: the gate would stop reading the current one', async (_name, list) => {
    mateSends(lab, [...list, BILLING])
    const entry = await stays('drops or changes contracts')
    expect(entry.update!.contracts).toEqual(['orders-api'])
    const out = await sync(lab)
    expect(out.hints.join('\n')).toContain('orders-api')
  })

  it('the new version has no contracts.json, or one that cannot be read', async () => {
    git(lab.mate, 'rm', '-q', 'contracts.json')
    commitAll(lab.mate, 'no contracts')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
    await stays('drops or changes contracts')
    put(lab.mate, 'contracts.json', '{ broken')
    commitAll(lab.mate, 'broken')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
    await stays('drops or changes contracts')
  })

  it('the new version is no longer a universe', async () => {
    git(lab.mate, 'rm', '-q', '.universe.json')
    commitAll(lab.mate, 'no marker')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
    await stays('no .universe.json')
  })

  it('it has local changes: a changed file, or a new one', async () => {
    mateSends(lab, [ORDERS, BILLING])
    put(lab.universe, 'applications/api/README.md', 'mine\n')
    await stays('it has local changes')
    git(lab.universe, 'checkout', '-q', '--', '.')
    put(lab.universe, 'notes.txt', 'mine\n')
    await stays('it has local changes')
  })

  it('a file hides its changes from git status', async () => {
    mateSends(lab, [ORDERS, BILLING])
    git(lab.universe, 'update-index', '--assume-unchanged', 'applications/api/README.md')
    put(lab.universe, 'applications/api/README.md', 'mine\n')
    await stays('assume-unchanged')
    expect(readFileSync(join(lab.universe, 'applications/api/README.md'), 'utf8')).toBe('mine\n')
  })

  it('an ignored local file is in the way: it is never overwritten', async () => {
    put(lab.universe, '.git/info/exclude', 'private.txt\n')
    put(lab.universe, 'private.txt', 'mine\n')
    put(lab.mate, 'private.txt', 'theirs\n')
    mateSends(lab, [ORDERS, BILLING])
    await stays('git did not move it')
    expect(readFileSync(join(lab.universe, 'private.txt'), 'utf8')).toBe('mine\n')
  })

  it('it has commits its upstream does not have', async () => {
    commitAll(lab.universe, 'mine')
    mateSends(lab, [ORDERS, BILLING])
    await stays('it has 1 commit(s) its upstream does not have')
  })

  it('its branch tracks no branch of the remote', async () => {
    git(lab.universe, 'checkout', '-q', '-b', 'draft')
    mateSends(lab, [ORDERS, BILLING])
    await stays('tracks no branch of that remote')
  })

  it('its branch tracks another local branch, which nobody sent', async () => {
    git(lab.universe, 'checkout', '-q', '-b', 'mine')
    contracts(lab.universe, [ORDERS, BILLING])
    commitAll(lab.universe, 'never sent')
    git(lab.universe, 'checkout', '-q', 'main')
    git(lab.universe, 'branch', '-q', '--set-upstream-to=mine')
    await stays('tracks no branch of that remote')
  })

  it('the new version moves a submodule, which the update would leave behind', async () => {
    const library = join(lab.base, 'library')
    mkdirSync(library)
    git(library, 'init', '-q', '-b', 'main')
    commitAll(library, 'one')
    git(lab.mate, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'shared')
    commitAll(lab.mate, 'add the submodule')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
    await stays('moves a submodule')
    git(lab.universe, 'pull', '-q', '--ff-only')
    git(lab.universe, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init')
    commitAll(library, 'two')
    git(join(lab.mate, 'shared'), 'pull', '-q')
    commitAll(lab.mate, 'move the submodule')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
    expect((await stays('moves a submodule')).local_changes).toBeNull()
    git(lab.universe, 'pull', '-q', '--ff-only')
    git(lab.universe, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q')
    git(lab.mate, 'rm', '-q', 'shared')
    commitAll(lab.mate, 'remove the submodule')
    git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
    await stays('moves a submodule')
  })

  it("it sits inside the project's folder", async () => {
    const inside = join(lab.project, 'uni')
    git(lab.project, 'clone', '-q', lab.remote, inside)
    put(lab.project, '.gitignore', 'uni/\n.rsct/\n')
    projectConfig(lab, { universe: { local: 'uni' } })
    commitAll(lab.project, 'universe inside')
    rmSync(lab.universe, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    lab.universe = inside
    await sync(lab, true)
    mateSends(lab, [ORDERS, BILLING])
    await stays("inside this project's folder")
  })

  it('it sits inside a project with no git, or inside the main worktree of a linked one', async () => {
    const inside = join(lab.project, 'uni')
    git(lab.project, 'clone', '-q', lab.remote, inside)
    put(lab.project, '.gitignore', 'uni/\n.rsct/\n')
    projectConfig(lab, { universe: { local: inside } })
    commitAll(lab.project, 'universe inside')
    rmSync(lab.universe, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    lab.universe = inside
    const main = lab.project
    lab.project = join(lab.base, 'linked')
    git(main, 'worktree', 'add', '-q', '-b', 'linked', lab.project)
    await sync(lab, true)
    mateSends(lab, [ORDERS, BILLING])
    await stays("inside this project's folder")
    lab.project = main
    rmSync(join(main, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(anchorFor(main).cause, 'mutation: a repository that went away adopted in the middle of the session').toBe('repository_changed')
    clearAnchorCache()
    await sync(lab, true)
    await stays("inside this project's folder")
  })
})

describe('what was never sent', () => {
  it('shows the files, the commits and the diff, and recommends that the developer sends it', async () => {
    contracts(lab.universe, [ORDERS, BILLING])
    git(lab.universe, 'commit', '-q', '-am', 'declare billing')
    put(lab.universe, 'applications/api/README.md', 'edited\n')
    put(lab.universe, 'new.txt', 'new\n')
    const out = await sync(lab)
    const local = out.universes[0]!.local_changes!
    expect(local.files.sort()).toEqual([' M applications/api/README.md', '?? new.txt'])
    expect(local.commits).toEqual([expect.stringMatching(/^[0-9a-f]+ declare billing$/)])
    expect(local.diff).toContain('billing-api')
    expect(local.diff).toContain('+edited')
    expect(local.cut).toBe(false)
    expect(out.hints.join('\n')).toContain('review and push the universe themselves')
  })

  it('is null when there is nothing, and also counts a branch that was never sent', async () => {
    expect((await synced()).local_changes).toBeNull()
    git(lab.universe, 'checkout', '-q', '-b', 'draft')
    commitAll(lab.universe, 'draft work')
    git(lab.universe, 'checkout', '-q', 'main')
    expect((await synced()).local_changes!.commits).toEqual([expect.stringContaining('draft work')])
  })

  it('is cut at a limit, and says so', async () => {
    put(lab.universe, 'applications/api/README.md', 'line\n'.repeat(2000))
    const local = (await synced()).local_changes!
    expect(local.diff.split('\n').length).toBeLessThanOrEqual(300)
    expect(local.cut).toBe(true)
  })

  it('is still shown when the fetch fails', async () => {
    put(lab.universe, 'new.txt', 'new\n')
    const out = await sync(lab, false, { fetcher: () => ({ ok: false, timedOut: false, stderr: 'fatal: Could not resolve host: x' }) })
    expect(out.status).toBe('not_synced')
    expect(out.universes[0]!.update).toBeNull()
    expect(out.universes[0]!.local_changes!.files).toEqual(['?? new.txt'])
  })
})

it('a program configured inside a submodule, which the dialog does not list, never runs', async () => {
  const inner = join(lab.universe, 'tools')
  mkdirSync(inner)
  git(inner, 'init', '-q', '-b', 'main')
  put(inner, 'a.txt', 'a\n')
  commitAll(inner, 'inner')
  git(lab.universe, 'add', 'tools')
  git(lab.universe, 'commit', '-q', '-m', 'tools')
  put(inner, '.git/info/attributes', '*.txt filter=f\n')
  git(inner, 'config', 'filter.f.clean', marker(lab, 'inner', 'cat'))
  put(inner, 'a.txt', 'b\n')
  expect((await synced()).local_changes!.commits).toHaveLength(1)
  expect(ran(lab)).toEqual([])
  git(inner, 'config', '--unset', 'filter.f.clean')
  commitAll(inner, 'moved')
  git(inner, 'config', 'diff.external', marker(lab, 'external'))
  git(lab.universe, 'config', 'diff.submodule', 'diff')
  expect((await synced()).local_changes!.diff).toContain('Subproject commit')
  expect(ran(lab)).toEqual([])
})

it('a program git runs to read the state does not run before it is approved', async () => {
  git(lab.universe, 'config', 'filter.f.clean', marker(lab, 'clean', 'cat'))
  put(lab.universe, '.git/info/attributes', '*.md filter=f\n')
  put(lab.universe, 'applications/api/README.md', 'edited\n')
  expect((await sync(lab)).status).toBe('approval_needed')
  expect(() => readFileSync(join(lab.marks, 'clean'))).toThrow()
  await sync(lab, true)
  expect(readFileSync(join(lab.marks, 'clean'), 'utf8')).toContain('ran')
})
