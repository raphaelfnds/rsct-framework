import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { checkRepoAnswer, hasGitEntry } from '../../src/lib/git-discovery.js'
import { canonicalPath } from '../../src/lib/canonical-path.js'
import { readRepositoryLayout } from '../../src/lib/git.js'
import { failureHints, resolveRepositoryAnchor } from '../../src/lib/repo-anchor.js'
import type * as GitLaunch from '../../src/lib/git-launch.js'

const launched = vi.hoisted(() => ({ calls: [] as { args: readonly string[]; cwd: string | undefined }[], refuseProbe: false }))

vi.mock('../../src/lib/git-launch.js', async (original) => {
  const real = await original<typeof GitLaunch>()
  return {
    ...real,
    runGitText: (...args: Parameters<typeof real.runGitText>) => {
      launched.calls.push({ args: args[0], cwd: typeof args[1].cwd === 'string' ? args[1].cwd : undefined })
      if (launched.refuseProbe && args[0][0] === '-C') throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
      return real.runGitText(...args)
    },
  }
})

function probes(): { args: readonly string[]; cwd: string | undefined }[] {
  return launched.calls.filter((call) => call.args[0] === '-C')
}

let box: string

beforeEach(() => {
  box = canonicalPath(mkdtempSync(join(tmpdir(), 'rsct-discovery-')))
  launched.calls = []
  launched.refuseProbe = false
})
afterEach(() => {
  vi.unstubAllEnvs()
  if (existsSync(box)) rmSync(box, { recursive: true, force: true })
})

const POSIX = process.platform !== 'win32'
const ROOT = process.getuid?.() === 0

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const GIT = hasGit()

function init(dir: string): void {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' })
}

function slash(p: string): string {
  return p.replace(/\\/g, '/')
}

function gitTop(cwd: string): { status: number | null; out: string } {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', env: process.env })
  return { status: r.status, out: (r.status === 0 ? r.stdout : r.stderr).trim() }
}

function unusedAt(dir: string): Record<string, unknown> {
  return { state: 'unknown', cause: 'unused_git', said: null, at: slash(dir) }
}

describe('hasGitEntry — any entry named .git counts, whatever it is', () => {
  it('a folder without .git has none', () => {
    expect(hasGitEntry(box), 'mutation: the answer fixed at true').toBe(false)
  })

  it('a .git folder and a .git file both count', () => {
    mkdirSync(join(box, 'dir', '.git'), { recursive: true })
    mkdirSync(join(box, 'file'))
    writeFileSync(join(box, 'file', '.git'), 'gitdir: elsewhere\n')
    expect(hasGitEntry(join(box, 'dir'))).toBe(true)
    expect(hasGitEntry(join(box, 'file')), 'mutation: only a folder counted').toBe(true)
  })

  it.runIf(POSIX)('a .git link that leads nowhere counts', () => {
    symlinkSync(join(box, 'nowhere'), join(box, '.git'))
    expect(hasGitEntry(box), 'mutation: the link followed, so a broken one is missed').toBe(true)
  })

  it.runIf(POSIX)('a .git that is a FIFO counts', () => {
    execFileSync('mkfifo', [join(box, '.git')])
    expect(hasGitEntry(box), 'mutation: only folders, files and links counted').toBe(true)
  })

  it.runIf(POSIX && !ROOT)('a .git that cannot be looked at counts', () => {
    mkdirSync(join(box, 'locked', 'inner'), { recursive: true })
    chmodSync(join(box, 'locked'), 0o000)
    try {
      expect(hasGitEntry(join(box, 'locked', 'inner')), 'mutation: an error of lstat read as no entry').toBe(true)
    } finally {
      chmodSync(join(box, 'locked'), 0o755)
    }
  })
})

describe.runIf(GIT)('readRepositoryLayout — inside a repository, the first .git met must be the one git used', () => {
  it('an empty .git folder inside a repository is a failure that names it, in the folder and below it', () => {
    const outer = join(box, 'outer')
    init(outer)
    const inner = join(outer, 'inner')
    mkdirSync(join(inner, '.git'), { recursive: true })
    mkdirSync(join(inner, 'src'))
    expect(gitTop(inner), 'precondition: git answers for the outer repository').toEqual({ status: 0, out: slash(outer) })
    expect(readRepositoryLayout(inner), 'mutation: the answer of git taken without looking at the .git on the way').toEqual(unusedAt(inner))
    expect(readRepositoryLayout(join(inner, 'src')), 'mutation: only the folder itself looked at').toEqual(unusedAt(inner))
  })

  it('a .git without HEAD inside a repository is a failure', () => {
    const outer = join(box, 'outer')
    init(outer)
    const inner = join(outer, 'inner')
    init(inner)
    rmSync(join(inner, '.git', 'HEAD'))
    expect(gitTop(inner), 'precondition: git answers for the outer repository').toEqual({ status: 0, out: slash(outer) })
    expect(readRepositoryLayout(inner)).toEqual(unusedAt(inner))
  })

  it.runIf(POSIX && !ROOT)('a .git git cannot read inside a repository is a failure, in the folder and below it', () => {
    const outer = join(box, 'outer')
    init(outer)
    const inner = join(outer, 'inner')
    init(inner)
    mkdirSync(join(inner, 'src'))
    chmodSync(join(inner, '.git'), 0o000)
    try {
      expect(gitTop(inner), 'precondition: git answers for the outer repository').toEqual({ status: 0, out: slash(outer) })
      expect(readRepositoryLayout(inner)).toEqual(unusedAt(inner))
      expect(readRepositoryLayout(join(inner, 'src'))).toEqual(unusedAt(inner))
    } finally {
      chmodSync(join(inner, '.git'), 0o755)
    }
  })

  it.runIf(POSIX)('a .git link that leads nowhere and a .git FIFO inside a repository are failures', () => {
    const outer = join(box, 'outer')
    init(outer)
    const linked = join(outer, 'linked')
    mkdirSync(linked)
    symlinkSync(join(box, 'nowhere'), join(linked, '.git'))
    const fifo = join(outer, 'fifo')
    mkdirSync(fifo)
    execFileSync('mkfifo', [join(fifo, '.git')])
    expect(gitTop(linked).out, 'precondition: git answers for the outer repository').toBe(slash(outer))
    expect(readRepositoryLayout(linked)).toEqual(unusedAt(linked))
    expect(checkRepoAnswer(fifo, outer, join(outer, '.git')), 'mutation: a FIFO .git not counted as an entry on the way').toEqual({ ok: false, failure: { cause: 'unused_git', said: null, at: slash(fifo) } })
    const answer = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: fifo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
    const refused = answer.stderr.split('\n').find((line) => line.startsWith('fatal: ') && line.includes(join(fifo, '.git')))
    if (answer.status === 0) {
      expect(answer.stdout.trim(), 'precondition: git answers for the outer repository').toBe(slash(outer))
      expect(readRepositoryLayout(fifo), 'mutation: a FIFO .git not counted as an entry on the way').toEqual(unusedAt(fifo))
    } else {
      expect({ status: answer.status, refused: refused !== undefined }, 'precondition: git refuses the FIFO itself').toEqual({ status: 128, refused: true })
      expect(readRepositoryLayout(fifo), 'mutation: the refusal of git about a FIFO .git read as an answer').toEqual({ state: 'unknown', cause: 'git_failed', said: refused })
    }
  })

  it('GIT_DIR naming another repository from a folder with a .git of its own is a failure', () => {
    const outer = join(box, 'outer')
    init(outer)
    const own = join(box, 'own')
    init(own)
    vi.stubEnv('GIT_DIR', join(outer, '.git'))
    expect(readRepositoryLayout(own), 'mutation: a .git designating another folder than the one git used read as fine').toEqual(unusedAt(own))
  })

  it('GIT_DIR and GIT_WORK_TREE with no .git on the way are confirmed', () => {
    const store = join(box, 'store.git')
    execFileSync('git', ['init', '-q', '--bare', store], { stdio: 'ignore' })
    const tree = join(box, 'tree')
    mkdirSync(join(tree, 'src'), { recursive: true })
    vi.stubEnv('GIT_DIR', store)
    vi.stubEnv('GIT_WORK_TREE', tree)
    expect(readRepositoryLayout(join(tree, 'src')), 'mutation: reaching the top without a .git read as a failure').toMatchObject({ state: 'repo', toplevel: slash(tree) })
  })

  it('a work tree above its .git folder, through core.worktree, is not refused', () => {
    const top = join(box, 'top')
    const holder = join(top, 'holder')
    init(holder)
    execFileSync('git', ['-C', holder, 'config', 'core.worktree', top], { stdio: 'ignore' })
    expect(gitTop(holder), 'precondition: git puts the top above the .git folder').toEqual({ status: 0, out: slash(top) })
    expect(readRepositoryLayout(holder), 'mutation: the walk asked to reach the top before it accepts the .git it met').toMatchObject({ state: 'repo', toplevel: slash(top) })
  })

  it('the walk stops at the .git git used, even below the top, whatever sits above it', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const holder = join(top, 'holder')
    init(holder)
    execFileSync('git', ['-C', holder, 'config', 'core.worktree', top], { stdio: 'ignore' })
    expect(gitTop(holder), 'precondition: git uses the .git of the holder for a top above it').toEqual({ status: 0, out: slash(top) })
    expect(readRepositoryLayout(holder), 'mutation: the walk goes on past the .git git used').toMatchObject({ state: 'repo', toplevel: slash(top) })
  })

  it('a .git file whose line ends in CR LF designates the folder it names, as it does for git', () => {
    const store = join(box, 'store')
    init(store)
    const here = join(box, 'here')
    mkdirSync(here)
    writeFileSync(join(here, '.git'), `gitdir: ${join(store, '.git')}\r\n`)
    expect(gitTop(here), 'precondition: git reads the file').toEqual({ status: 0, out: slash(here) })
    expect(readRepositoryLayout(here), 'mutation: only LF cut from the end of the line').toMatchObject({ state: 'repo', toplevel: slash(here) })
  })

  it.runIf(POSIX)('a .git link to a .git file designates what the file names, relative to the folder of the link', () => {
    const store = join(box, 'store')
    init(store)
    const files = join(box, 'deep', 'files')
    mkdirSync(files, { recursive: true })
    writeFileSync(join(files, 'gitfile'), `gitdir: ${join(store, '.git')}\n`)
    const here = join(box, 'here')
    mkdirSync(here)
    symlinkSync(join(files, 'gitfile'), join(here, '.git'))
    expect(gitTop(here).status, 'precondition: git follows the link to the file').toBe(0)
    expect(readRepositoryLayout(here), 'mutation: a link to a file not read as a .git file').toMatchObject({ state: 'repo', toplevel: slash(here) })
    writeFileSync(join(files, 'gitfile'), 'gitdir: ../store/.git\n')
    expect(gitTop(here).status, 'precondition: git resolves the relative line from the folder of the link').toBe(0)
    expect(readRepositoryLayout(here), 'mutation: the relative line resolved from the folder of the file the link points to').toMatchObject({ state: 'repo', toplevel: slash(here) })
  })

  it.runIf(POSIX)('a .git link to the .git folder of another repository designates it, as it does for git', () => {
    const store = join(box, 'store')
    init(store)
    const here = join(box, 'here')
    mkdirSync(here)
    symlinkSync(join(store, '.git'), join(here, '.git'))
    expect(gitTop(here), 'precondition: git follows the link').toEqual({ status: 0, out: slash(here) })
    expect(readRepositoryLayout(here), 'mutation: a link to a folder not followed').toMatchObject({ state: 'repo', toplevel: slash(here) })
  })

  it('a repository nested in another is its own, and the walk stops at its .git', () => {
    const outer = join(box, 'outer')
    init(outer)
    const inner = join(outer, 'inner')
    init(inner)
    mkdirSync(join(inner, 'src'))
    expect(readRepositoryLayout(join(inner, 'src')), 'mutation: the walk goes on past the .git git used').toMatchObject({ state: 'repo', toplevel: slash(inner) })
  })

  it('an answer whose top is not above the folder is one RSCT cannot read', () => {
    const here = join(box, 'here')
    const elsewhere = join(box, 'elsewhere')
    mkdirSync(here)
    mkdirSync(elsewhere)
    expect(checkRepoAnswer(here, elsewhere, join(elsewhere, '.git')), 'mutation: walking past the root read as confirmed').toEqual({ ok: false, failure: { cause: 'unexpected_answer', said: null } })
  })
})

describe.runIf(GIT)('readRepositoryLayout — "not a git repository" with a .git git passed over', () => {
  it('a .git in the folder itself is a failure, with no probe', () => {
    const here = join(box, 'here')
    mkdirSync(join(here, '.git'), { recursive: true })
    expect(gitTop(here).status, 'precondition: git says it is not a repository').toBe(128)
    expect(readRepositoryLayout(here), 'mutation: the folder itself not looked at').toEqual(unusedAt(here))
    expect(probes()).toHaveLength(0)
  })

  it('no .git above: not a repository, and no probe at all', () => {
    const here = join(box, 'a', 'b')
    mkdirSync(here, { recursive: true })
    expect(readRepositoryLayout(here)).toEqual({ state: 'not_a_repo' })
    expect(probes(), 'mutation: a probe for a folder without .git').toHaveLength(0)
  })

  it('an empty .git above, with no ceiling, is a failure that names it, after one probe from the folder', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    expect(gitTop(here).status, 'precondition: git says it is not a repository').toBe(128)
    expect(readRepositoryLayout(here), 'mutation: no walk up on "not a git repository"').toEqual(unusedAt(top))
    const seen = probes()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.cwd, 'mutation: the probe run from the folder it looks at').toBe(here)
    expect(seen[0]!.args.slice(0, 2)).toEqual(['-C', top])
  })

  it('a valid repository above, past the ceiling, stays not a repository after one probe', () => {
    mkdirSync(join(box, '.git'))
    const top = join(box, 'top')
    init(top)
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', join(top, 'pkg'))
    expect(gitTop(here).status, 'precondition: the ceiling stops git').toBe(128)
    expect(readRepositoryLayout(here), 'mutation: a valid repository above read as passed over').toEqual({ state: 'not_a_repo' })
    expect(probes(), 'mutation: the walk goes on past the first .git').toHaveLength(1)
  })

  it('an empty .git above a ceiling that git honours stays not a repository', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', join(top, 'pkg'))
    expect(readRepositoryLayout(here), 'mutation: the ceiling not looked at').toEqual({ state: 'not_a_repo' })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', top)
    expect(readRepositoryLayout(here), 'mutation: a ceiling at the folder with the .git not counted').toEqual({ state: 'not_a_repo' })
  })

  it('an empty .git between the folder and the ceiling is passed over, whatever git would say above the ceiling', () => {
    const above = join(box, 'above')
    mkdirSync(above)
    writeFileSync(join(above, '.git'), 'not a gitfile\n')
    const middle = join(above, 'middle')
    mkdirSync(join(middle, '.git'), { recursive: true })
    const here = join(middle, 'pkg')
    mkdirSync(here)
    vi.stubEnv('GIT_CEILING_DIRECTORIES', above)
    expect(gitTop(here).status, 'precondition: the ceiling stops git before the gitfile above').toBe(128)
    expect(readRepositoryLayout(here), 'mutation: the probe free to climb past the folder it looks at').toEqual(unusedAt(middle))
  })

  it('a ceiling equal to the folder does not count', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const here = join(top, 'pkg')
    mkdirSync(here, { recursive: true })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', here)
    expect(readRepositoryLayout(here), 'mutation: a ceiling equal to the folder counted').toEqual(unusedAt(top))
  })

  it('an empty entry before a ceiling leaves the ceiling in force; a relative entry is skipped', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', ['', join(top, 'pkg')].join(delimiter))
    expect(readRepositoryLayout(here), 'mutation: the entries after an empty one dropped').toEqual({ state: 'not_a_repo' })
    const before = process.cwd()
    process.chdir(box)
    try {
      const entry = relative(process.cwd(), join(top, 'pkg'))
      expect(isAbsolute(entry), 'precondition: the entry is relative').toBe(false)
      vi.stubEnv('GIT_CEILING_DIRECTORIES', entry)
      expect(readRepositoryLayout(here), 'mutation: a relative entry resolved against the working folder').toEqual(unusedAt(top))
    } finally {
      process.chdir(before)
    }
  })

  it.runIf(POSIX)('a ceiling spelled through a link counts', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    symlinkSync(join(top, 'pkg'), join(box, 'pkg-link'))
    vi.stubEnv('GIT_CEILING_DIRECTORIES', join(box, 'pkg-link'))
    expect(readRepositoryLayout(here), 'mutation: the ceiling compared by its spelling only').toEqual({ state: 'not_a_repo' })
  })

  it('a .git above that git dies on, past the ceiling, stays not a repository', () => {
    const top = join(box, 'top')
    mkdirSync(top)
    writeFileSync(join(top, '.git'), 'not a gitfile\n')
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', join(top, 'pkg'))
    expect(readRepositoryLayout(here), 'mutation: a probe that dies on the .git read as passed over').toEqual({ state: 'not_a_repo' })
  })

  it('a repository above owned by another user, past the ceiling, stays not a repository', () => {
    const top = join(box, 'top')
    init(top)
    const here = join(top, 'pkg', 'app')
    mkdirSync(here, { recursive: true })
    vi.stubEnv('GIT_CEILING_DIRECTORIES', join(top, 'pkg'))
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    const alone = spawnSync('git', ['-C', top, 'rev-parse', '--git-dir'], { encoding: 'utf8', env: process.env })
    expect(alone.stderr, 'precondition: git refuses the owner of the repository above').toMatch(/dubious ownership/)
    expect(readRepositoryLayout(here)).toEqual({ state: 'not_a_repo' })
  })

  it('a probe git cannot start is a failure of that call', () => {
    const top = join(box, 'top')
    mkdirSync(join(top, '.git'), { recursive: true })
    const here = join(top, 'pkg')
    mkdirSync(here, { recursive: true })
    launched.refuseProbe = true
    expect(readRepositoryLayout(here), 'mutation: a probe that did not run read as git stopping').toMatchObject({ state: 'unknown', cause: 'git_missing' })
  })

  it.runIf(POSIX)('a valid repository above that git did not reach, with no ceiling RSCT can see, stays not a repository', () => {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const top = join(box, 'top')
    init(top)
    const here = join(top, 'pkg')
    mkdirSync(here)
    const bin = join(box, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase "$*" in *--git-common-dir*) echo 'fatal: not a git repository (or any of the parent directories): .git' >&2; exit 128 ;; esac\nexec '${real}' "$@"\n`,
    )
    chmodSync(join(bin, 'git'), 0o755)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    expect(readRepositoryLayout(here), 'mutation: the answer of the probe ignored, so the ceiling guess decides').toEqual({ state: 'not_a_repo' })
  })

  it.runIf(POSIX)('at a mount point named by git, the folder git did not look at is not looked at', () => {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const above = join(box, 'above')
    const mountRoot = join(above, 'mnt')
    const here = join(mountRoot, 'pkg')
    mkdirSync(here, { recursive: true })
    mkdirSync(join(above, '.git'))
    const bin = join(box, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase "$*" in *--git-common-dir*) printf 'fatal: not a git repository (or any parent up to mount point %s)\\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).\\n' '${above}' >&2; exit 128 ;; esac\nexec '${real}' "$@"\n`,
    )
    chmodSync(join(bin, 'git'), 0o755)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    expect(readRepositoryLayout(here), 'mutation: the folder named by git as the mount point looked at').toEqual({ state: 'not_a_repo' })
    expect(probes()).toHaveLength(0)
    mkdirSync(join(mountRoot, '.git'))
    expect(readRepositoryLayout(here), 'mutation: the walk stops at the mount root instead of above it').toEqual(unusedAt(mountRoot))
  })
})

describe.runIf(GIT)('the anchor words for a .git git did not use', () => {
  it('name the folder, keep git words out, and point to the folder without asking to remove it', () => {
    const outer = join(box, 'outer')
    init(outer)
    const inner = join(outer, 'inner')
    mkdirSync(join(inner, '.git'), { recursive: true })
    const a = resolveRepositoryAnchor(inner)
    expect(a.status, 'mutation: the anchor follows the outer repository').toBe('unavailable')
    expect(a.cause).toBe('unused_git')
    expect(a.detail, 'mutation: the folder left out of the words').toBe(
      `git could not confirm which repository this folder belongs to: a .git at ${slash(inner)} that git did not use (git cannot read it, or it is not a repository)`,
    )
    const hints = failureHints('unused_git')
    expect(hints).toHaveLength(1)
    expect(hints[0]).toContain('should be a repository')
    expect(hints[0], 'mutation: the hint asks to remove the .git').not.toMatch(/delete|remove|rm /i)
  })
})
