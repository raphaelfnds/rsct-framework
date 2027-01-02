import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gitRepoStatus, headFileReader, readGitState, readRepositoryLayout } from '../../src/lib/git.js'
import { sameDirectory } from '../../src/lib/canonical-path.js'
import { clearAnchorCache, worktreeInfoFor, worktreeTopOf } from '../../src/lib/repo-anchor.js'
import { inCallScope } from '../../src/lib/call-scope.js'
import { effectiveAuditor } from '../../src/lib/auditor-project.js'
import type * as GitLaunch from '../../src/lib/git-launch.js'

const launched = vi.hoisted(() => ({ count: 0 }))

vi.mock('../../src/lib/git-launch.js', async (original) => {
  const real = await original<typeof GitLaunch>()
  return {
    ...real,
    runGitText: (...args: Parameters<typeof real.runGitText>) => {
      launched.count += 1
      return real.runGitText(...args)
    },
  }
})

const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@t.t']

function git(cwd: string, args: string[]): string {
  return execFileSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

let base: string

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'rsct-layout-'))
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

function repo(name = 'r'): string {
  const dir = join(base, name)
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q'])
  writeFileSync(join(dir, 'README.md'), 'x\n')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-qm', 'init'])
  return dir
}

function below(top: string, ...parts: string[]): string {
  const dir = join(top, ...parts)
  mkdirSync(dir, { recursive: true })
  return dir
}

describe('readRepositoryLayout — one git call, three states', () => {
  it('names the top of a repository opened at its top', () => {
    const top = repo()
    const layout = readRepositoryLayout(top)
    expect(layout.state).toBe('repo')
    if (layout.state !== 'repo') return
    expect(sameDirectory(layout.toplevel, top)).toBe(true)
    expect(layout.isWorktree, 'mutation: a main worktree read as linked').toBe(false)
    expect(layout.name).toBeNull()
  })

  it('names the top from a folder below it, without calling it a linked worktree', () => {
    const top = repo()
    const layout = readRepositoryLayout(below(top, 'a', 'b'))
    expect(layout.state, 'mutation: the relative common dir resolved against anything but the folder').toBe('repo')
    if (layout.state !== 'repo') return
    expect(sameDirectory(layout.toplevel, top)).toBe(true)
    expect(layout.isWorktree).toBe(false)
  })

  it('tells a linked worktree by its git dir, and names it', () => {
    const top = repo()
    const wt = join(base, 'wt2')
    git(top, ['worktree', 'add', '-q', wt, '-b', 'feat/other'])
    const layout = readRepositoryLayout(wt)
    expect(layout.state).toBe('repo')
    if (layout.state !== 'repo') return
    expect(layout.isWorktree, 'mutation: git dir and common dir compared as the same').toBe(true)
    expect(layout.name).toBe('wt2')
    expect(sameDirectory(layout.toplevel, wt)).toBe(true)
    expect(sameDirectory(layout.commonDir, join(top, '.git'))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('resolves git paths from the real folder when a link sits in the middle of the path', () => {
    const top = repo()
    below(top, 'sub', 'proj')
    symlinkSync(join(top, 'sub'), join(base, 'sublink'))
    const layout = readRepositoryLayout(join(base, 'sublink', 'proj'))
    expect(layout.state, 'mutation: the relative paths resolved against the path as given').toBe('repo')
    if (layout.state !== 'repo') return
    expect(sameDirectory(layout.commonDir, join(top, '.git'))).toBe(true)
    expect(layout.isWorktree).toBe(false)
  })

  it('reads a folder outside git as not a repository', () => {
    const plain = below(base, 'plain')
    expect(readRepositoryLayout(plain)).toEqual({ state: 'not_a_repo' })
    expect(worktreeInfoFor(plain)).toMatchObject({ in_git_repo: false, state: 'not_a_repo', said: null })
  })

  it('reads git refusing a folder it does not trust as a failure, with what git said', () => {
    const top = repo()
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    expect(gitRepoStatus(top), 'precondition: this git refuses the folder').toBe('unknown')
    const layout = readRepositoryLayout(top)
    expect(layout.state, 'mutation: every git failure read as not a repository').toBe('unknown')
    if (layout.state !== 'unknown') return
    expect(layout.cause).toBe('not_trusted')
    expect(layout.said).toContain('dubious ownership')
    expect(worktreeInfoFor(top)).toMatchObject({ in_git_repo: false, state: 'unknown' })
  })

  it('reads a .git file naming a missing folder as a failure, not as no repository', () => {
    const broken = below(base, 'broken')
    writeFileSync(join(broken, '.git'), `gitdir: ${join(base, 'gone').replace(/\\/g, '/')}\n`)
    const layout = readRepositoryLayout(broken)
    expect(layout.state, 'mutation: any "not a git repository" line read as no repository').toBe('unknown')
    expect(gitRepoStatus(broken), 'mutation: gitRepoStatus keeps the loose match').toBe('unknown')
  })

  it.skipIf(process.platform === 'win32')('refuses an answer that is not four lines (a path holding a line break)', () => {
    const top = repo('nl\nx')
    const layout = readRepositoryLayout(below(top, 'sub'))
    expect(layout, 'mutation: the four-line and the folder-exists checks dropped').toEqual({ state: 'unknown', cause: 'unexpected_answer', said: null })
  })

  it('reads a folder that does not exist as its own failure, not as git missing', () => {
    expect(readRepositoryLayout(join(base, 'nowhere')), 'mutation: the folder check dropped').toEqual({ state: 'unknown', cause: 'folder_missing', said: null })
  })

  it('reads git that does not run as a failure', () => {
    const top = repo()
    vi.stubEnv('PATH', below(base, 'empty'))
    expect(readRepositoryLayout(top), 'mutation: git that does not run read as no repository').toEqual({ state: 'unknown', cause: 'git_missing', said: null })
  })

  it('reads a bare repository as no work tree', () => {
    const bare = below(base, 'bare.git')
    git(bare, ['init', '-q', '--bare'])
    const layout = readRepositoryLayout(bare)
    expect(layout.state, 'mutation: a bare repository read as no repository').toBe('unknown')
    if (layout.state !== 'unknown') return
    expect(layout.cause).toBe('no_work_tree')
  })
})

describe('gitRepoStatus and readGitState — a .git git passed over is a failure, with its folder', () => {
  it('answer unknown where git answers for the outer repository', () => {
    const top = repo()
    const inner = below(top, 'inner')
    mkdirSync(join(inner, '.git'))
    expect(gitRepoStatus(inner), 'mutation: gitRepoStatus takes the answer of git without the walk').toBe('unknown')
    const state = readGitState(inner)
    expect(state.available).toBe(false)
    expect(state.failure, 'mutation: the failure dropped from the git state').toEqual({ cause: 'unused_git', said: null, at: realpathSync.native(inner).replace(/\\/g, '/') })
    expect(readGitState(top).failure).toBeNull()
    expect(readGitState(below(base, 'plain')).failure, 'mutation: a folder outside git read as a failure').toBeNull()
  })
})

describe('headFileReader — a file at HEAD in three states', () => {
  it('reads a committed file, and a file only on disk as absent', () => {
    const top = repo()
    writeFileSync(join(top, '.rsct.json'), '{"a":1}\n')
    const read = headFileReader({ state: 'repo', top })
    expect(read('.rsct.json'), 'mutation: the working copy read as HEAD').toEqual({ state: 'absent' })
    git(top, ['add', '.rsct.json'])
    git(top, ['commit', '-qm', 'cfg'])
    expect(headFileReader({ state: 'repo', top })('.rsct.json')).toEqual({ state: 'present', text: '{"a":1}\n' })
  })

  it('reads a path from the top of the repository', () => {
    const top = repo()
    writeFileSync(join(below(top, 'sub'), 'f'), 'deep\n')
    git(top, ['add', 'sub/f'])
    git(top, ['commit', '-qm', 'f'])
    expect(headFileReader({ state: 'repo', top })('sub/f')).toEqual({ state: 'present', text: 'deep\n' })
  })

  it('reads a repository with no commit yet as absent', () => {
    const top = below(base, 'unborn')
    git(top, ['init', '-q'])
    writeFileSync(join(top, '.rsct.json'), '{}\n')
    expect(headFileReader({ state: 'repo', top })('.rsct.json'), 'mutation: an unborn HEAD read as a failure').toEqual({ state: 'absent' })
  })

  it('reads a folder outside git as absent', () => {
    expect(headFileReader({ state: 'not_a_repo', top: below(base, 'plain') })('.rsct.json'), 'mutation: no repository read as a failure').toEqual({ state: 'absent' })
  })

  it('reads a top that git calls a repository no more as failed, and a folder that never was one as absent', () => {
    const top = repo()
    renameSync(join(top, '.git'), join(top, '.git-away'))
    expect(headFileReader({ state: 'repo', top })('.rsct.json'), 'mutation: a repository that went away read as a folder outside git').toMatchObject({ state: 'failed' })
    expect(headFileReader({ state: 'not_a_repo', top })('.rsct.json')).toEqual({ state: 'absent' })
  })

  it('keeps the auditor on when the .git of its top goes away inside one call', () => {
    const top = repo()
    writeFileSync(join(top, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true } }))
    git(top, ['add', '.rsct.json'])
    git(top, ['commit', '-qm', 'cfg'])
    rmSync(join(top, '.rsct.json'))
    inCallScope(() => {
      expect(worktreeTopOf(top).state).toBe('repo')
      renameSync(join(top, '.git'), join(top, '.git-away'))
      const auditor = effectiveAuditor(top)
      expect(auditor.enabled, 'mutation: the switch at HEAD read as absent once the .git is gone').toBe(true)
      expect(auditor.warnings.join('\n')).toContain('git could not read .rsct.json at HEAD')
    })
  })

  it('reads a HEAD whose commit object is gone as failed, and stops at that failure', () => {
    const top = repo()
    writeFileSync(join(top, '.rsct.json'), '{"auditor":{"enabled":true}}\n')
    git(top, ['add', '.rsct.json'])
    git(top, ['commit', '-qm', 'cfg'])
    const sha = git(top, ['rev-parse', 'HEAD'])
    const object = join(top, '.git', 'objects', sha.slice(0, 2), sha.slice(2))
    chmodSync(object, 0o644)
    rmSync(object)
    const read = headFileReader({ state: 'repo', top })
    expect(read('.rsct.json').state, 'mutation: the git show messages read as absent').toBe('failed')
    const before = launched.count
    expect(read('README.md').state).toBe('failed')
    expect(launched.count, 'mutation: later reads run git again after a failure').toBe(before)
  })

  it('reads a file larger than 1 MiB whole', () => {
    const top = repo()
    const big = 'x'.repeat(1_300_000)
    writeFileSync(join(top, 'big.txt'), big)
    git(top, ['add', 'big.txt'])
    git(top, ['commit', '-qm', 'big'])
    const read = headFileReader({ state: 'repo', top })('big.txt')
    expect(read.state, 'mutation: the read buffer left at its default').toBe('present')
    if (read.state === 'present') expect(read.text.length).toBe(big.length)
  })
})
