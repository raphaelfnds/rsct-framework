import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, sep, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  resolveRepositoryAnchor,
  sameDirectory,
  LOCAL_ANCHORS,
  canonicalPath,
  anchorFor,
  worktreeTopOf,
  worktreeInfoFor,
  clearAnchorCache,
  repositoryDialogLine,
} from '../../src/lib/repo-anchor.js'
import { inCallScope } from '../../src/lib/call-scope.js'
import { effectiveAuditor } from '../../src/lib/auditor-project.js'
import { unconfirmedAnchorReason } from '../../src/lib/gate-dialog.js'
import { phaseStatePath } from '../../src/lib/phase-scope.js'
import type * as GitLaunch from '../../src/lib/git-launch.js'

const launched = vi.hoisted(() => ({ count: 0, failWorktreeList: false }))

vi.mock('../../src/lib/git-launch.js', async (original) => {
  const real = await original<typeof GitLaunch>()
  return {
    ...real,
    runGitText: (...args: Parameters<typeof real.runGitText>) => {
      launched.count += 1
      if (launched.failWorktreeList && args[0].includes('worktree')) throw Object.assign(new Error('git failed'), { status: 128, stderr: 'fatal: cannot list\n' })
      return real.runGitText(...args)
    },
  }
})

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const GIT = hasGit()

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 't@t.t'])
  git(dir, ['config', 'user.name', 't'])
  writeFileSync(join(dir, 'README.md'), '# app\n')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-qm', 'init'])
}

let box: string

beforeEach(() => {
  box = canonicalPath(mkdtempSync(join(tmpdir(), 'rsct-anchor-')))
})
afterEach(() => {
  if (existsSync(box)) rmSync(box, { recursive: true, force: true })
})

describe.runIf(GIT)('resolveRepositoryAnchor — the four derivation cases', () => {
  it('plain repo: the declared root IS the anchor root', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    const a = resolveRepositoryAnchor(repo)
    expect(a.status, 'mutation: the derivation always answers relocated').toBe('same')
    expect(sameDirectory(a.root, repo)).toBe(true)
    expect(a.detail).toBeNull()
  })

  it('crafted subdirectory: resolves BACK to the repository, which is the defect', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    const crafted = join(repo, 'docs', 'scratch')
    mkdirSync(crafted, { recursive: true })

    const a = resolveRepositoryAnchor(crafted)
    expect(a.status).toBe('relocated')
    expect(sameDirectory(a.root, repo), 'mutation: the declared root returned instead of the top of the repository').toBe(true)
    expect(a.detail, 'mutation: a relocation left unsaid').toContain('repository this action lands in')
  })

  it('linked worktree: resolves to the MAIN worktree, so the ceiling survives `git worktree add`', () => {
    const main = join(box, 'main')
    initRepo(main)
    const wt = join(box, 'wt')
    git(main, ['worktree', 'add', '-q', '-b', 'feat/x', wt])

    const a = resolveRepositoryAnchor(wt)
    expect(a.status).toBe('relocated')
    expect(sameDirectory(a.root, main), 'mutation: the top of the linked worktree taken for the main worktree').toBe(true)
  })

  it('submodule: resolves to its own working root, NEVER under .git/modules', () => {
    const child = join(box, 'child')
    initRepo(child)
    const parent = join(box, 'parent')
    initRepo(parent)
    try {
      git(parent, [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '-q',
        child.replace(/\\/g, '/'),
        'vendor/child',
      ])
    } catch {
      return
    }
    const sub = join(parent, 'vendor', 'child')
    if (!existsSync(sub)) return

    const a = resolveRepositoryAnchor(sub)
    expect(a.root.replace(/\\/g, '/'), 'mutation: the folder above the common git folder, inside .git/modules').not.toContain('/.git/')
    expect(sameDirectory(a.root, sub)).toBe(true)
    expect(a.status).toBe('same')
  })

  it('monorepo package: relocates to the repository root and says so', () => {
    const repo = join(box, 'mono')
    initRepo(repo)
    const pkg = join(repo, 'packages', 'app')
    mkdirSync(pkg, { recursive: true })

    const a = resolveRepositoryAnchor(pkg)
    expect(a.status).toBe('relocated')
    expect(sameDirectory(a.root, repo)).toBe(true)
    expect(a.detail, 'mutation: the relocation detail dropped').not.toBeNull()
  })

  it('five legitimate spellings of one root all compare equal', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    const abs = resolve(repo)
    const forms = [
      abs,
      abs + sep,
      abs.replace(/\\/g, '/'),
      abs.charAt(0).toLowerCase() + abs.slice(1),
      join(abs, '.', '.'),
    ]
    for (const form of forms) {
      expect(resolveRepositoryAnchor(form).status, `mutation: a spelling of the root compared raw: ${form}`).toBe('same')
    }
  })
})

const REFUSED = 'GIT_TEST_ASSUME_DIFFERENT_OWNER'

function top(dir: string): string {
  return canonicalPath(dir).replace(/\\/g, '/')
}

function gitRefuses(dir: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: dir, stdio: 'pipe' })
    return false
  } catch {
    return true
  }
}

describe('resolveRepositoryAnchor — a git failure is never read as "not a repository"', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('a folder outside any repository is not-applicable, with no cause', () => {
    const plain = join(box, 'plain')
    mkdirSync(plain, { recursive: true })
    const a = resolveRepositoryAnchor(plain)
    expect(a.status, 'mutation: the discovery message read as a failure').toBe('not-applicable')
    expect(sameDirectory(a.root, plain)).toBe(true)
    expect(a.detail).toContain('not a git repository')
    expect(a.cause).toBeNull()
  })

  it.runIf(GIT)('git refusing the folder is UNAVAILABLE, says why in git words, and names no identity', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    vi.stubEnv(REFUSED, '1')
    expect(gitRefuses(repo), 'precondition: git refuses the folder').toBe(true)
    const a = resolveRepositoryAnchor(repo)
    expect(a.status, 'mutation: a git failure read as "not a repository" (#196)').toBe('unavailable')
    expect(a.cause).toBe('not_trusted')
    expect(a.identity, 'mutation: an identity kept for a folder git refused').toBeNull()
    expect(sameDirectory(a.root, repo)).toBe(true)
    expect(a.detail, "mutation: git's words dropped from the detail").toMatch(/dubious ownership/)
    expect(a.detail).not.toContain('not enforced')
  })

  it.runIf(GIT)('a linked worktree whose worktree list fails is UNAVAILABLE, never a guessed root', () => {
    const main = join(box, 'main')
    initRepo(main)
    const wt = join(box, 'wt')
    git(main, ['worktree', 'add', '-q', '-b', 'feat/x', wt])
    const a = resolveRepositoryAnchor(wt, { readMainWorktree: () => ({ ok: false, cause: 'git_failed', said: 'fatal: listing failed' }) })
    expect(a.status, 'mutation: fall back to dirname(common dir) when worktree list fails').toBe('unavailable')
    expect(a.cause).toBe('git_failed')
    expect(a.detail).toContain('fatal: listing failed')
  })

  it.runIf(GIT && process.platform !== 'win32')('a project reached through a link has the identity of its real path', () => {
    const real = join(box, 'real')
    initRepo(join(real, 'app'))
    const link = join(box, 'link')
    symlinkSync(real, link)
    const viaLink = resolveRepositoryAnchor(join(link, 'app'))
    const direct = resolveRepositoryAnchor(join(real, 'app'))
    expect(direct.identity).not.toBeNull()
    expect(viaLink.identity, 'mutation: relative git paths resolved against the spelling of the path').toBe(direct.identity)
    expect(viaLink.status).toBe('same')
  })
})

describe.runIf(GIT)('anchorFor — what is kept, and for how long', () => {
  beforeEach(() => {
    clearAnchorCache()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    clearAnchorCache()
  })

  it('each call asks git once, and the anchor, the top and the worktree share that answer', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    inCallScope(() => expect(anchorFor(repo).status).toBe('same'))
    inCallScope(() => {
      const before = launched.count
      expect(anchorFor(repo).status).toBe('same')
      expect(worktreeTopOf(repo)).toEqual({ state: 'repo', top: top(repo) })
      expect(worktreeInfoFor(repo).state).toBe('repo')
      expect(launched.count - before, 'mutation: the reference taken without asking git, or the top read through a cache of its own').toBe(1)
    })
  })

  it('a failure outside a tool call is not kept', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    vi.stubEnv(REFUSED, '1')
    expect(anchorFor(repo).status).toBe('unavailable')
    vi.unstubAllEnvs()
    expect(anchorFor(repo).status, 'mutation: a failure kept for the process').toBe('same')
  })

  it('inside one tool call a failure is resolved once and kept to the end of the call', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    vi.stubEnv(REFUSED, '1')
    inCallScope(() => {
      const before = launched.count
      expect(anchorFor(repo).status).toBe('unavailable')
      const once = launched.count
      expect(once - before).toBe(1)
      vi.unstubAllEnvs()
      expect(anchorFor(repo).status, 'mutation: the call does not keep its own answer').toBe('unavailable')
      expect(worktreeTopOf(repo).state).toBe('unknown')
      expect(launched.count, 'mutation: a failure resolved again inside the same call').toBe(once)
    })
    expect(anchorFor(repo).status, 'mutation: the failure leaked out of the call').toBe('same')
  })

  it('two interleaved calls each keep their own answer', async () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    const seen: string[] = []
    let firstRead!: () => void
    const afterFirst = new Promise<void>((done) => {
      firstRead = done
    })
    let secondRead!: () => void
    const afterSecond = new Promise<void>((done) => {
      secondRead = done
    })
    await Promise.all([
      inCallScope(async () => {
        vi.stubEnv(REFUSED, '1')
        seen.push(`a1 ${anchorFor(repo).status}`)
        vi.unstubAllEnvs()
        firstRead()
        await afterSecond
        seen.push(`a2 ${anchorFor(repo).status}`)
      }),
      inCallScope(async () => {
        await afterFirst
        seen.push(`b ${anchorFor(repo).status}`)
        secondRead()
      }),
    ])
    expect(seen, "mutation: the process cache read before the call's own answer").toEqual(['a1 unavailable', 'b same', 'a2 unavailable'])
    renameSync(join(repo, '.git'), join(repo, '.git-away'))
    expect(anchorFor(repo).cause, 'mutation: the success of the second call not kept as the reference').toBe('repository_changed')
  })

  it('worktreeTopOf answers in three states', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    const sub = join(repo, 'packages', 'app')
    mkdirSync(sub, { recursive: true })
    expect(worktreeTopOf(sub)).toEqual({ state: 'repo', top: top(repo) })
    const plain = join(box, 'plain')
    mkdirSync(plain, { recursive: true })
    expect(worktreeTopOf(plain)).toEqual({ state: 'not_a_repo', top: top(plain) })
    const refused = join(box, 'refused')
    initRepo(refused)
    vi.stubEnv(REFUSED, '1')
    expect(worktreeTopOf(refused), 'mutation: a failure answered as the folder').toMatchObject({ state: 'unknown', cause: 'not_trusted' })
  })

  it("the dialog line under a failure shows the folder, never git's words", () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    vi.stubEnv(REFUSED, '1')
    const line = repositoryDialogLine(repo)
    expect(line).toMatch(/^Folder: .+ \(git could not confirm the repository\)$/)
    expect(line, "mutation: git's words put in the OS dialog").not.toMatch(/dubious|fatal|git said/)
  })
})

const AUDITOR_ON = JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true } })

describe.runIf(GIT)('anchorFor — the first answer is the reference, and a change refuses', () => {
  beforeEach(() => {
    clearAnchorCache()
  })
  afterEach(() => {
    clearAnchorCache()
  })

  it('git init in a package of a monorepo whose auditor is on refuses, with the auditor still on, until the .git goes', () => {
    const mono = join(box, 'mono')
    initRepo(mono)
    writeFileSync(join(mono, '.rsct.json'), AUDITOR_ON)
    const pkg = join(mono, 'packages', 'app')
    mkdirSync(pkg, { recursive: true })
    expect(anchorFor(pkg).status).toBe('relocated')
    expect(effectiveAuditor(pkg).enabled).toBe(true)
    git(pkg, ['init', '-q'])
    expect(anchorFor(pkg), 'mutation: the new answer of git adopted, so the auditor reads the package alone').toMatchObject({ status: 'unavailable', cause: 'repository_changed' })
    expect(anchorFor(pkg).detail).toContain('restart Claude Code')
    expect(effectiveAuditor(pkg).enabled, 'mutation: the auditor switched off in the middle of the session').toBe(true)
    expect(unconfirmedAnchorReason(pkg, 'commit'), 'mutation: the gates let a commit through on the new answer').not.toBeNull()
    rmSync(join(pkg, '.git'), { recursive: true, force: true })
    expect(anchorFor(pkg).status, 'mutation: a change remembered after git answers as it did at first').toBe('relocated')
  })

  it('a .git that goes away refuses, and counts again when it comes back', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    expect(anchorFor(repo).status).toBe('same')
    renameSync(join(repo, '.git'), join(repo, '.git-away'))
    expect(anchorFor(repo), 'mutation: "not a git repository" adopted after a repository').toMatchObject({ status: 'unavailable', cause: 'repository_changed' })
    renameSync(join(repo, '.git-away'), join(repo, '.git'))
    expect(anchorFor(repo).status).toBe('same')
  })

  it('git init in a folder that was in no repository is adopted; in the folder above it is a change', () => {
    const plain = join(box, 'plain')
    mkdirSync(plain)
    expect(anchorFor(plain).status).toBe('not-applicable')
    git(plain, ['init', '-q'])
    expect(anchorFor(plain).status, 'mutation: a first repository in the folder itself refused').toBe('same')
    renameSync(join(plain, '.git'), join(plain, '.git-away'))
    expect(anchorFor(plain).cause, 'mutation: the adopted answer not kept as the new reference').toBe('repository_changed')

    const loose = join(box, 'holder', 'loose')
    mkdirSync(loose, { recursive: true })
    expect(anchorFor(loose).status).toBe('not-applicable')
    git(join(box, 'holder'), ['init', '-q'])
    expect(anchorFor(loose), 'mutation: any repository adopted after "not a git repository"').toMatchObject({ status: 'unavailable', cause: 'repository_changed' })

    const main = join(box, 'main')
    initRepo(main)
    const empty = join(box, 'empty')
    mkdirSync(empty)
    expect(anchorFor(empty).status).toBe('not-applicable')
    git(main, ['worktree', 'add', '-q', '-b', 'feat/y', empty])
    expect(anchorFor(empty), 'mutation: a worktree whose state lives in another folder adopted as a first repository').toMatchObject({ status: 'unavailable', cause: 'repository_changed' })
  })

  it('a top moved by core.worktree is a change', () => {
    const top = join(box, 'top')
    const holder = join(top, 'holder')
    initRepo(holder)
    expect(anchorFor(holder).status).toBe('same')
    git(holder, ['config', 'core.worktree', top])
    expect(anchorFor(holder), 'mutation: the top left out of the comparison').toMatchObject({ status: 'unavailable', cause: 'repository_changed' })
  })

  it('a failure in one call leaves the reference as it was', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    expect(anchorFor(repo).status).toBe('same')
    vi.stubEnv(REFUSED, '1')
    expect(anchorFor(repo).cause).toBe('not_trusted')
    vi.unstubAllEnvs()
    expect(anchorFor(repo).status, 'mutation: a failure taken as the new reference').toBe('same')
  })

  it('a linked worktree lists the worktrees for the reference only, then asks git once per call', () => {
    const main = join(box, 'main')
    initRepo(main)
    const wt = join(box, 'wt')
    git(main, ['worktree', 'add', '-q', '-b', 'feat/x', wt])
    const first = launched.count
    inCallScope(() => expect(anchorFor(wt).status).toBe('relocated'))
    expect(launched.count - first).toBe(2)
    const next = launched.count
    inCallScope(() => expect(anchorFor(wt).status).toBe('relocated'))
    expect(launched.count - next, 'mutation: the worktrees listed again when git answers as before').toBe(1)
  })

  it('a worktree list that fails in the first call is not kept as the reference', () => {
    const main = join(box, 'main')
    initRepo(main)
    const wt = join(box, 'wt')
    git(main, ['worktree', 'add', '-q', '-b', 'feat/x', wt])
    launched.failWorktreeList = true
    try {
      expect(anchorFor(wt).status).toBe('unavailable')
    } finally {
      launched.failWorktreeList = false
    }
    expect(anchorFor(wt).status, 'mutation: a failing worktree list kept as the reference').toBe('relocated')
  })

  it('clearAnchorCache forgets the reference', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    expect(anchorFor(repo).status).toBe('same')
    renameSync(join(repo, '.git'), join(repo, '.git-away'))
    clearAnchorCache()
    expect(anchorFor(repo).status, 'mutation: the reference kept past clearAnchorCache').toBe('not-applicable')
  })
})

describe.runIf(GIT)('D2 is pinned — the per-checkout anchors must NOT follow the repository', () => {
  it('phase-state stays at the DECLARED root even when the log relocates', () => {
    const repo = join(box, 'mono')
    initRepo(repo)
    const pkg = join(repo, 'packages', 'app')
    mkdirSync(pkg, { recursive: true })

    expect(resolveRepositoryAnchor(pkg).status, 'the fixture itself is not a relocating shape').toBe('relocated')

    expect(LOCAL_ANCHORS).toContain('phase-state.json')
    expect(sameDirectory(dirname(phaseStatePath(pkg)), join(pkg, '.rsct')), 'mutation: phase-state follows the repository anchor').toBe(true)
    expect(sameDirectory(dirname(phaseStatePath(pkg)), join(repo, '.rsct'))).toBe(false)
  })

  it('every name in LOCAL_ANCHORS is one the code actually keeps local', () => {
    expect([...LOCAL_ANCHORS].sort(), 'mutation: a name in LOCAL_ANCHORS the code does not keep local').toEqual(
      ['phase-state.json', 'phase-state.lock', 'scripts'].sort(),
    )
  })
})

describe('canonicalPath — the class that broke 4 of 6 CI cells', () => {
  it('resolves a path whose TAIL does not exist yet', () => {
    const target = join(box, 'does-not-exist', 'a.log')
    expect(canonicalPath(target), 'mutation: no ancestor walk for a path whose tail does not exist').toBe(join(canonicalPath(box), 'does-not-exist', 'a.log'))
  })

  it('two spellings of one non-existent path compare equal', () => {
    expect(sameDirectory(join(box, 'x', 'y'), join(box, '.', 'x', 'y')), 'mutation: canonicalPath dropped from the comparison').toBe(true)
  })

  it('a SYMLINKED directory compares equal to its target', () => {
    const target = join(box, 'real')
    const link = join(box, 'link')
    mkdirSync(target, { recursive: true })
    try {
      symlinkSync(target, link, 'junction')
    } catch {
      return
    }
    expect(sameDirectory(link, target), 'mutation: a link compared by its spelling').toBe(true)
  })
})

describe('sameDirectory', () => {
  it('distinguishes genuinely different directories', () => {
    expect(sameDirectory(join(box, 'a'), join(box, 'b')), 'mutation: only the last name compared').toBe(false)
  })

  it('treats a trailing separator and a mixed separator as the same path', () => {
    const p = join(box, 'a', 'b')
    expect(sameDirectory(p, p + sep), 'mutation: a trailing separator kept in the comparison').toBe(true)
    expect(sameDirectory(p, p.replace(/\\/g, '/'))).toBe(true)
  })
})
