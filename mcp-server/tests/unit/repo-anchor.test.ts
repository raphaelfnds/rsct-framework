import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, sep, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  resolveRepositoryAnchor,
  sameDirectory,
  LOCAL_ANCHORS,
  canonicalPath,
  anchorFor,
  worktreeTopOf,
  clearAnchorCache,
  repositoryDialogLine,
} from '../../src/lib/repo-anchor.js'
import { inCallScope } from '../../src/lib/call-scope.js'
import { phaseStatePath } from '../../src/lib/phase-scope.js'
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

/**
 * #92 — the shared anchors must resolve at the repository the mutation lands
 * in, not at the string the caller supplied.
 *
 * Every case below was MEASURED against real git before the module existed, and
 * two of them are the reason the derivation is conditional rather than a
 * one-liner: a linked worktree and a submodule disagree about which single git
 * command gives the right answer.
 */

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
    // Mutation that reddens: make the derivation always return `relocated`.
    const repo = join(box, 'repo')
    initRepo(repo)
    const a = resolveRepositoryAnchor(repo)
    expect(a.status).toBe('same')
    expect(sameDirectory(a.root, repo)).toBe(true)
    expect(a.detail).toBeNull()
  })

  it('crafted subdirectory: resolves BACK to the repository, which is the defect', () => {
    // Mutation that reddens: return the declared root instead of the toplevel.
    const repo = join(box, 'repo')
    initRepo(repo)
    const crafted = join(repo, 'docs', 'scratch')
    mkdirSync(crafted, { recursive: true })

    const a = resolveRepositoryAnchor(crafted)
    expect(a.status).toBe('relocated')
    expect(sameDirectory(a.root, repo)).toBe(true)
    // The relocation must be SAYABLE — a silent move is the surprise D1 forbids.
    expect(a.detail).toContain('repository this action lands in')
  })

  it('linked worktree: resolves to the MAIN worktree, so the ceiling survives `git worktree add`', () => {
    // Mutation that reddens: use `--show-toplevel` for the worktree branch too.
    const main = join(box, 'main')
    initRepo(main)
    const wt = join(box, 'wt')
    git(main, ['worktree', 'add', '-q', '-b', 'feat/x', wt])

    const a = resolveRepositoryAnchor(wt)
    expect(a.status).toBe('relocated')
    expect(sameDirectory(a.root, main)).toBe(true)
  })

  it('submodule: resolves to its own working root, NEVER under .git/modules', () => {
    // Mutation that reddens: use `dirname(--git-common-dir)`, which lands
    // inside `.git/modules/<path>` — measured, and invisible to the developer.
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
      return // environment forbids file-protocol submodules; nothing to assert
    }
    const sub = join(parent, 'vendor', 'child')
    if (!existsSync(sub)) return

    const a = resolveRepositoryAnchor(sub)
    expect(a.root.replace(/\\/g, '/')).not.toContain('/.git/')
    expect(sameDirectory(a.root, sub)).toBe(true)
    expect(a.status).toBe('same')
  })

  it('monorepo package: relocates to the repository root and says so', () => {
    // Mutation that reddens: drop the relocation detail from the result.
    const repo = join(box, 'mono')
    initRepo(repo)
    const pkg = join(repo, 'packages', 'app')
    mkdirSync(pkg, { recursive: true })

    const a = resolveRepositoryAnchor(pkg)
    expect(a.status).toBe('relocated')
    expect(sameDirectory(a.root, repo)).toBe(true)
    expect(a.detail).not.toBeNull()
  })

  it('five legitimate spellings of one root all compare equal', () => {
    // Mutation that reddens: drop `resolve`, or drop the trailing-separator
    // strip. MEASURED baseline: a naive `===` passes only 2 of these 5, so a
    // test that passed before the fix would be vacuous.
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
      expect(resolveRepositoryAnchor(form).status, `spelling: ${form}`).toBe('same')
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

  it('an answer without a failure is kept for the process, one answer for the anchor and the top', () => {
    const repo = join(box, 'repo')
    initRepo(repo)
    expect(anchorFor(repo).status).toBe('same')
    const before = launched.count
    expect(anchorFor(repo).status).toBe('same')
    expect(worktreeTopOf(repo)).toEqual({ state: 'repo', top: top(repo) })
    expect(launched.count, 'mutation: a success not kept, or the top read through a cache of its own').toBe(before)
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
    const before = launched.count
    expect(anchorFor(repo).status).toBe('same')
    expect(launched.count, 'mutation: the success of the second call not kept').toBe(before)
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

describe.runIf(GIT)('D2 is pinned — the per-checkout anchors must NOT follow the repository', () => {
  it('phase-state stays at the DECLARED root even when the log relocates', () => {
    // Mutation that reddens: make `phaseStatePath` use `anchorFor(root).root`.
    //
    // This test exists because the Rv sweep found `LOCAL_ANCHORS` was dead — an
    // exported list that READ as authoritative and that nothing consulted — and
    // that the decision it described was pinned by nothing at all. Relocating
    // phase-state would put two parallel worktrees on one advisory lock, and
    // MEASURED, that lock does not wait or retry: the second writer is refused
    // outright. D2 kept it local precisely to avoid that, on the very flow the
    // framework recommends for complex work.
    const repo = join(box, 'mono')
    initRepo(repo)
    const pkg = join(repo, 'packages', 'app')
    mkdirSync(pkg, { recursive: true })

    // Precondition: this IS a relocating shape, or the assertion is vacuous.
    expect(resolveRepositoryAnchor(pkg).status).toBe('relocated')

    expect(LOCAL_ANCHORS).toContain('phase-state.json')
    expect(sameDirectory(dirname(phaseStatePath(pkg)), join(pkg, '.rsct'))).toBe(true)
    expect(sameDirectory(dirname(phaseStatePath(pkg)), join(repo, '.rsct'))).toBe(false)
  })

  it('every name in LOCAL_ANCHORS is one the code actually keeps local', () => {
    // Mutation that reddens: add 'audit.log' to LOCAL_ANCHORS. The list must
    // describe the code, not aspire to it — a constant that drifts from what it
    // documents is worse than no constant, because it reads as enforcement.
    expect([...LOCAL_ANCHORS].sort()).toEqual(
      ['phase-state.json', 'phase-state.lock', 'scripts'].sort(),
    )
  })
})

describe('canonicalPath — the class that broke 4 of 6 CI cells', () => {
  it('resolves a path whose TAIL does not exist yet', () => {
    // Mutation that reddens: call realpathSync on the full path and return the
    // input when it throws. A containment candidate (an `audit.path` target)
    // usually does not exist yet, and without the ancestor walk it would keep
    // the caller's spelling while the base kept the canonical one — the two
    // sides of one comparison canonicalized differently.
    const target = join(box, 'does-not-exist', 'a.log')
    expect(canonicalPath(target)).toBe(join(canonicalPath(box), 'does-not-exist', 'a.log'))
  })

  it('two spellings of one non-existent path compare equal', () => {
    // Mutation that reddens: drop canonicalPath from `comparable`.
    expect(sameDirectory(join(box, 'x', 'y'), join(box, '.', 'x', 'y'))).toBe(true)
  })

  it('a SYMLINKED directory compares equal to its target', () => {
    // This is the macOS CI failure in portable form: `/var` is a symlink to
    // `/private/var`, so `tmpdir()` and git disagreed about the same directory
    // and every anchor test read `relocated`. Windows needs privileges for
    // directory symlinks, so a refusal here is skipped rather than failed.
    const target = join(box, 'real')
    const link = join(box, 'link')
    mkdirSync(target, { recursive: true })
    try {
      symlinkSync(target, link, 'junction')
    } catch {
      return
    }
    expect(sameDirectory(link, target)).toBe(true)
  })
})

describe('sameDirectory', () => {
  it('distinguishes genuinely different directories', () => {
    // Mutation that reddens: compare only the basename.
    expect(sameDirectory(join(box, 'a'), join(box, 'b'))).toBe(false)
  })

  it('treats a trailing separator and a mixed separator as the same path', () => {
    // Mutation that reddens: drop the trailing-separator strip.
    const p = join(box, 'a', 'b')
    expect(sameDirectory(p, p + sep)).toBe(true)
    expect(sameDirectory(p, p.replace(/\\/g, '/'))).toBe(true)
  })
})
