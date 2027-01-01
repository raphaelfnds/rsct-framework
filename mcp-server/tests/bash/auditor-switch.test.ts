import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { effectiveAuditor } from '../../src/lib/auditor-project.js'
import { anchorFor, clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { commitAll, initSweepRepo } from '../sweep-repo.js'

const PROMPTS = resolve(__dirname, '..', '..', '..', 'prompts')
const SWITCH = /^function auditorSwitch\(start\) \{\n[\s\S]*?\n\}\n/gm

export function switchCopies(file = '01-setup.md'): string[] {
  const text = readFileSync(join(PROMPTS, file), 'utf8').replace(/\r/g, '')
  return [...text.matchAll(SWITCH)].map((m) => m[0])
}

interface Switch {
  state: string
  detail: string
}

function mirror(dir: string, env: NodeJS.ProcessEnv = process.env): Switch {
  const code = `${switchCopies()[0]}\nprocess.stdout.write(JSON.stringify(auditorSwitch(process.argv[1])))`
  const r = spawnSync(process.execPath, ['-e', code, dir], { encoding: 'utf8', env, timeout: 30_000 })
  return JSON.parse(r.stdout) as Switch
}

let base: string

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

const ON = JSON.stringify({ rsct_version: '1.0.0', auditor: { enabled: true } })
const OFF = JSON.stringify({ rsct_version: '1.0.0', auditor: { enabled: false } })

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-switch-')))
  mkdirSync(join(base, 'p'))
  clearAnchorCache()
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

type Fixture = (root: string) => string

const clean: Array<[string, Fixture, boolean]> = [
  ['outside git, with no file', (root) => root, false],
  ['outside git, turned on', (root) => (put(join(root, '.rsct.json'), ON), root), true],
  ['outside git, turned on in a file that starts with a BOM', (root) => (put(join(root, '.rsct.json'), `\uFEFF${ON}`), root), true],
  [
    'a first setup: on in the working copy, not yet at HEAD',
    (root) => (initSweepRepo(root), commitAll(root), put(join(root, '.rsct.json'), ON), root),
    true,
  ],
  [
    'on at HEAD only',
    (root) => (initSweepRepo(root), put(join(root, '.rsct.json'), ON), commitAll(root), put(join(root, '.rsct.json'), OFF), root),
    true,
  ],
  ['off everywhere', (root) => (initSweepRepo(root), put(join(root, '.rsct.json'), OFF), commitAll(root), root), false],
  [
    'on in the top folder, read from a package two levels down',
    (root) => (initSweepRepo(root), put(join(root, '.rsct.json'), ON), put(join(root, 'a', 'b', 'x.txt'), 'x'), commitAll(root), join(root, 'a', 'b')),
    true,
  ],
  ['"true" written as a string', (root) => (initSweepRepo(root), put(join(root, '.rsct.json'), '{ "auditor": { "enabled": "true" } }'), commitAll(root), root), false],
  ['a file whose root is a list', (root) => (put(join(root, '.rsct.json'), `[${ON}]`), root), false],
  ['an auditor key that is not an object', (root) => (put(join(root, '.rsct.json'), '{ "auditor": true }'), root), false],
  ['a repository with no commit, turned on', (root) => (initSweepRepo(root), put(join(root, '.rsct.json'), ON), root), true],
  ['a repository with no commit and no file', (root) => (initSweepRepo(root), root), false],
]

const mutations: Record<string, string> = {
  'outside git, with no file': 'a missing file read as a failure',
  'outside git, turned on': 'the working copy not read',
  'outside git, turned on in a file that starts with a BOM': 'the BOM kept, so the file reads as broken',
  'a first setup: on in the working copy, not yet at HEAD': 'a file absent from HEAD read as a failure',
  'on at HEAD only': 'the copy at HEAD not read',
  'off everywhere': 'a block with enabled false counted as on',
  'on in the top folder, read from a package two levels down': 'the folders above the package not read',
  '"true" written as a string': 'a string counted as on',
  'a file whose root is a list': 'a list read as a block',
  'an auditor key that is not an object': 'a bare true counted as on',
  'a repository with no commit, turned on': 'a repository without HEAD read as a failure',
  'a repository with no commit and no file': 'a repository without HEAD read as on',
}

describe('the auditor switch of the setup reads what the server reads (#166)', () => {
  it('every copy of the switch in the setup prompt is the same text', () => {
    const copies = switchCopies()
    expect(copies.length, 'mutation: the switch removed from the setup').toBeGreaterThanOrEqual(1)
    for (const copy of copies) expect(copy, 'mutation: one copy of the switch edited alone').toBe(copies[0])
    const text = readFileSync(join(PROMPTS, '01-setup.md'), 'utf8').replace(/\r/g, '')
    const splits = [...text.matchAll(/^' "\$\(pwd\)" 2>\/dev\/null\) \|\| AUDITOR_SWITCH=[\s\S]*?\nesac\n/gm)].map((m) => m[0])
    expect(splits.length, 'mutation: a copy of the switch read without its split').toBe(copies.length)
    for (const split of splits) expect(split, 'mutation: one split of the switch answer edited alone').toBe(splits[0])
    expect(splits[0]).toContain('AUDITOR_EFFECTIVE="${AUDITOR_SWITCH%% *}"\nAUDITOR_SOURCE="${AUDITOR_SWITCH#* }"')
  })

  it.each(clean)('gives the server answer: %s', (name, fixture, expected) => {
    const dir = fixture(join(base, 'p'))
    const server = effectiveAuditor(dir).enabled
    expect(server, 'the fixture itself does not give the expected server answer').toBe(expected)
    expect(mirror(dir).state, `mutation: ${mutations[name]}`).toBe(expected ? 'on' : 'off')
  }, 60_000)

  it.skipIf(process.platform === 'win32')('gives the server answer for a project reached through a link', () => {
    const real = join(base, 'real')
    mkdirSync(real)
    initSweepRepo(real)
    commitAll(real)
    put(join(real, '.rsct.json'), ON)
    const link = join(base, 'link')
    symlinkSync(real, link)
    expect(effectiveAuditor(link).enabled).toBe(true)
    expect(mirror(link).state, 'mutation: no real path, so the walk passes the top of the repository').toBe('on')
  }, 60_000)

  it('answers unknown, never off, when a file above cannot be parsed', () => {
    const root = join(base, 'p')
    initSweepRepo(root)
    put(join(root, '.rsct.json'), '{ broken')
    put(join(root, 'pkg', '.rsct.json'), OFF)
    commitAll(root)
    const found = mirror(join(root, 'pkg'))
    expect(found.state, 'mutation: broken JSON read as off').toBe('unknown')
    expect(found.detail).toContain('.rsct.json is not valid JSON')
  }, 60_000)

  it('answers unknown when the file is a folder, and the server reads it as absent', () => {
    const root = join(base, 'p')
    mkdirSync(join(root, '.rsct.json'), { recursive: true })
    expect(effectiveAuditor(root).enabled).toBe(false)
    const found = mirror(root)
    expect(found.state, 'mutation: an unreadable file read as absent').toBe('unknown')
    expect(found.detail, 'mutation: the file named by its full path').toBe('.rsct.json cannot be read')
  })

  it('answers unknown when git cannot run inside a repository', () => {
    const root = join(base, 'p')
    initSweepRepo(root)
    put(join(root, '.rsct.json'), ON)
    commitAll(root)
    const empty = join(base, 'empty-path')
    mkdirSync(empty)
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) if (key.toUpperCase() !== 'PATH') env[key] = value
    env.PATH = empty
    const found = mirror(root, env)
    expect(found.state, 'mutation: a git that cannot run read as outside git').toBe('unknown')
    expect(found.detail, 'mutation: a git that never ran left unnamed').toContain(': git did not run')
  })

  it('names the first line git printed when it refuses the repository', () => {
    const root = join(base, 'p')
    initSweepRepo(root)
    put(join(root, '.rsct.json'), ON)
    commitAll(root)
    const found = mirror(root, { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' })
    expect(found.state).toBe('unknown')
    expect(found.detail, 'mutation: git said nothing in the detail').toContain('git said "fatal: detected dubious ownership in repository at ')
    expect(found.detail.slice(found.detail.indexOf('git said')), 'mutation: more than the first line of git').not.toMatch(/safe\.directory|To add an exception|[\r\n\\]/)
  })

  it('answers unknown, never off, in a folder where git finds no work tree', () => {
    const bare = join(base, 'bare.git')
    const init = spawnSync('git', ['init', '-q', '--bare', bare], { encoding: 'utf8' })
    expect(init.status, init.stderr).toBe(0)
    put(join(bare, '.rsct.json'), OFF)
    expect(anchorFor(bare).status, 'the fixture itself is not a failure for the server').toBe('unavailable')
    const found = mirror(bare)
    expect(found.state, 'mutation: a folder without a work tree read as outside git').toBe('unknown')
    expect(found.detail).toBe(`git found no work tree at ${bare}`)
  })

  it('answers unknown when the .git file of a worktree points to a folder that is gone', () => {
    const root = join(base, 'p')
    put(join(root, '.rsct.json'), OFF)
    writeFileSync(join(root, '.git'), `gitdir: ${join(base, 'gone')}\n`)
    expect(anchorFor(root).status, 'the fixture itself is not a failure for the server').toBe('unavailable')
    const found = mirror(root)
    expect(found.state, 'mutation: a git failure other than the discovery message read as outside git').toBe('unknown')
    expect(found.detail, 'mutation: git said nothing in the detail').toContain('git said "fatal: ')
  })

  it('answers unknown when git names a GIT_DIR that is gone, in words that start like the discovery message', () => {
    const root = join(base, 'p')
    put(join(root, '.rsct.json'), OFF)
    const gone = join(base, 'gone')
    const saved = process.env.GIT_DIR
    process.env.GIT_DIR = gone
    clearAnchorCache()
    try {
      expect(anchorFor(root).status, 'the fixture itself is not a failure for the server').toBe('unavailable')
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = saved
      clearAnchorCache()
    }
    const found = mirror(root, { ...process.env, GIT_DIR: gone })
    expect(found.detail, 'the fixture itself: git did not name the missing GIT_DIR').toContain('git said "fatal: not a git repository: ')
    expect(found.state, 'mutation: any "not a git repository" read as outside git').toBe('unknown')
  })

  describe.skipIf(process.platform === 'win32')('with a git that prints the discovery message', () => {
    function fakeGit(script: string): NodeJS.ProcessEnv {
      const bin = join(base, 'fake-bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'git'), `#!/bin/sh\n${script}\n`)
      chmodSync(join(bin, 'git'), 0o755)
      return { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` }
    }

    it('reads outside git when the message comes on a later line', () => {
      const root = join(base, 'p')
      const env = fakeGit(`printf 'warning: a note first\\nfatal: not a git repository (or any of the parent directories): .git\\n' >&2; exit 128`)
      expect(mirror(root, env).state, 'mutation: only the first line of git read for the discovery message').toBe('off')
    })

    it('answers unknown when git prints the message but does not exit 128', () => {
      const root = join(base, 'p')
      const env = fakeGit(`printf 'fatal: not a git repository (or any of the parent directories): .git\\n' >&2; exit 1`)
      expect(mirror(root, env).state, 'mutation: the exit code of git not checked').toBe('unknown')
    })
  })

  it.skipIf(process.platform === 'win32')('turns the backslashes and double quotes git printed into safe characters', () => {
    const root = join(base, 'p\\x"y')
    mkdirSync(root)
    initSweepRepo(root)
    put(join(root, '.rsct.json'), ON)
    commitAll(root)
    const found = mirror(root, { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' })
    expect(found.state).toBe('unknown')
    const quoted = found.detail.slice(found.detail.indexOf('git said "') + 'git said "'.length, -1)
    expect(quoted, 'mutation: a backslash or a double quote git printed kept in the detail').toContain("p/x'y")
    expect(quoted, 'mutation: a backslash or a double quote git printed kept in the detail').not.toMatch(/[\r\n\\"]/)
  })
})
