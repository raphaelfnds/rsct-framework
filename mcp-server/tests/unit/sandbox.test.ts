import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LOCAL_ANCHORS, SHARED_ANCHORS } from '../../src/lib/repo-anchor.js'
import { bashAvailable } from '../bash/lib/bash-lint.js'
import { bashBin } from '../bash/lib/resolve-bash.js'
import {
  RUNTIME_STATE,
  ceilingFor,
  copyWithoutRuntimeState,
  describeChanges,
  enterFileFolder,
  fixtureCopy,
  guardMessage,
  isRuntimeState,
  runGuardMessage,
  scrubEnv,
  snapshot,
  visibleRepository,
} from '../sandbox.js'

const WINDOWS_BASH = process.platform === 'win32' && bashAvailable()

const made: string[] = []
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sbx-'))
  made.push(dir)
  return dir
}
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(resolve(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

const PAST = new Date('2020-01-01T00:00:00Z')

function age(...paths: string[]): void {
  for (const path of paths) utimesSync(path, PAST, PAST)
}

describe('the repository guard', () => {
  it('reports what was added, changed and deleted', () => {
    const root = folder()
    write(join(root, 'kept.txt'), 'k')
    write(join(root, 'changed.txt'), 'abc')
    write(join(root, 'deleted.txt'), 'd')
    age(join(root, 'kept.txt'), join(root, 'changed.txt'), join(root, 'deleted.txt'), root)
    const before = snapshot([root])
    writeFileSync(join(root, 'changed.txt'), 'xyz')
    rmSync(join(root, 'deleted.txt'))
    write(join(root, 'added.txt'), 'a')
    expect(describeChanges(before, snapshot([root]), root), 'mutation: deletions or same-size rewrites go unreported').toEqual([
      'A added.txt',
      'D deleted.txt',
      'M ./',
      'M changed.txt',
    ])
  })

  it('catches a file created and removed again inside a folder', () => {
    const root = folder()
    mkdirSync(join(root, '.rsct'))
    age(join(root, '.rsct'), root)
    const before = snapshot([root])
    writeFileSync(join(root, '.rsct', 'phase-state.json'), '{}')
    rmSync(join(root, '.rsct', 'phase-state.json'))
    expect(describeChanges(before, snapshot([root]), root), 'mutation: folders are recorded without their mtime').toEqual(['M .rsct/'])
  })

  it.skipIf(process.platform === 'win32')('catches a permission change that was put back', () => {
    const root = folder()
    write(join(root, 'f.txt'), 'f')
    age(join(root, 'f.txt'), root)
    const mode = statSync(join(root, 'f.txt')).mode & 0o777
    const before = snapshot([root])
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    chmodSync(join(root, 'f.txt'), 0o600)
    chmodSync(join(root, 'f.txt'), mode)
    utimesSync(join(root, 'f.txt'), PAST, PAST)
    expect(describeChanges(before, snapshot([root]), root), 'mutation: ctime left out of the record').toEqual(['M f.txt'])
  })

  it('sees nothing when nothing was written, and skips roots that do not exist', () => {
    const root = folder()
    write(join(root, 'a.txt'), 'a')
    const roots = [root, join(root, 'absent')]
    expect(describeChanges(snapshot(roots), snapshot(roots), root), 'mutation: a root that does not exist throws or shows up as a change').toEqual([])
  })

  it('names the paths, the parallel caveat, how to confirm and how to fix', () => {
    const changes = Array.from({ length: 23 }, (_, i) => `A tests/fixtures/x${String(i).padStart(2, '0')}`)
    const message = guardMessage(changes, 'this test file (mcp-server/tests/unit/a.test.ts)')
    expect(message).toContain('23 path(s) in the repository changed while this test file (mcp-server/tests/unit/a.test.ts) ran:')
    expect(message).toContain('  A tests/fixtures/x19')
    expect(message, 'mutation: the list is not capped').not.toContain('x20')
    expect(message).toContain('… and 3 more')
    expect(message).toContain('the writer may be this file or another file that ran at the same time')
    expect(message).toContain('npx vitest run <file>')
    expect(message).toContain('fixtureCopy()')
  })
})

describe('the run-level guard message', () => {
  it('lists the paths and says where a write with no failing file came from', () => {
    const message = runGuardMessage(['A .rsct/audit.log'])
    expect(message, 'mutation: the run-level message drops the list').toContain('  A .rsct/audit.log')
    expect(message).toContain('1 path(s) in the repository changed during the test run:')
    expect(message).toContain('whose own check never ran')
    expect(message).toContain('fixtureCopy()')
  })
})

describe('the fixture copy', () => {
  it('leaves out runtime state and keeps the tracked files beside it', () => {
    const from = folder()
    const kept = ['.rsct.json', '.rsct/scripts/terminal-guard.js', '.rsct/memory/notes.md', 'audit.log', 'docs/reports/r.md']
    const dropped = [
      '.rsct/phase-state.json',
      '.rsct/phase-state.lock',
      '.rsct/audit.log',
      '.rsct/approvals-seen.json',
      '.rsct/approvals-seen.json.tmp',
      '.rsct/.gitignore',
      '.rsct/reports/a.json',
      '.rsct/auditor/b.json',
      '.rsct/memory/sessions/c.json',
      'inner/.rsct/phase-state.json',
    ]
    for (const rel of [...kept, ...dropped]) write(join(from, rel), rel)
    const to = join(folder(), 'copy')
    copyWithoutRuntimeState(from, to)
    for (const rel of kept) expect(existsSync(join(to, rel)), `kept: ${rel}`).toBe(true)
    for (const rel of dropped) expect(existsSync(join(to, rel)), `mutation: the filter let ${rel} through`).toBe(false)
  })

  it('covers every runtime anchor the product writes', () => {
    for (const anchor of [...SHARED_ANCHORS, ...LOCAL_ANCHORS.filter((name) => name !== 'scripts')]) {
      expect(isRuntimeState(`.rsct/${anchor.replace(/\/$/, '')}`), `mutation: ${anchor}, which the product writes, left out of RUNTIME_STATE`).toBe(true)
    }
    expect(RUNTIME_STATE, 'mutation: .gitignore, which protectRelocatedState writes, left out of RUNTIME_STATE').toContain('.gitignore')
  })

  it('copies every fixture, so the universe fixture still finds its sibling', () => {
    const copy = fixtureCopy()
    expect(copy.startsWith(tmpdir()), 'mutation: the copy made outside the temporary folder').toBe(true)
    expect(existsSync(join(copy, 'sample-rsct', '.rsct', 'scripts', 'terminal-guard.js')), 'mutation: the copy filter drops the tracked guard scripts').toBe(true)
    const local = JSON.parse(readFileSync(join(copy, 'sample-rsct-universe', '.rsct.json'), 'utf8')).universe.local
    expect(existsSync(join(copy, 'sample-rsct-universe', local, '.universe.json')), 'mutation: one fixture copied alone, without its ../sample-universe sibling').toBe(true)
  })
})

describe('the run environment', () => {
  it("puts the given folder ahead of the user's git ceilings, and alone when the user has none", () => {
    expect(ceilingFor('/temp', undefined), 'mutation: an empty entry added when the user has no ceiling').toBe('/temp')
    expect(ceilingFor('/temp', ''), 'mutation: an empty entry added when the user has no ceiling').toBe('/temp')
    expect(ceilingFor('/temp', '/user'), 'mutation: the user ceiling goes first').toBe(`/temp${delimiter}/user`)
  })

  it.each(['win32', 'linux'] as const)('without the global setup, keeps git from climbing out of the temporary folders a %s test file sees', (platform) => {
    const repo = realpathSync.native(folder())
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' })
    const systemTemp = join(repo, 'temp')
    mkdirSync(systemTemp)
    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env.RSCT_TEST_RUN
    delete env.GIT_CEILING_DIRECTORIES
    const fileRoot = enterFileFolder(env, platform, systemTemp)
    expect(dirname(fileRoot), 'mutation: the file folder made outside the system temp folder').toBe(systemTemp)
    expect(env.TMPDIR, 'mutation: TMPDIR left at the system temp folder').toBe(fileRoot)
    expect(env.TEMP, 'mutation: TEMP and TMP set per file on Windows').toBe(platform === 'win32' ? systemTemp : fileRoot)
    expect(env.TMP, 'mutation: TMP left out').toBe(env.TEMP)
    for (const name of ['TMPDIR', 'TEMP'] as const) {
      expect(visibleRepository(env[name] ?? '', env), `mutation: the ceiling is the folder ${name} names, where git still climbs, or none`).toBeNull()
    }
  })

  it.each(['win32', 'linux'] as const)('with the global setup, gives a %s test file its own folder in the run folder and leaves the ceiling alone', (platform) => {
    const run = folder()
    const systemTemp = folder()
    const env: NodeJS.ProcessEnv = { RSCT_TEST_RUN: run, GIT_CEILING_DIRECTORIES: 'from-the-global-setup' }
    const fileRoot = enterFileFolder(env, platform, systemTemp)
    expect(dirname(fileRoot), 'mutation: the file folder made in the system temp folder instead of the run folder').toBe(run)
    expect(env.TMPDIR, 'mutation: TMPDIR left at the run folder').toBe(fileRoot)
    expect(env.TEMP, 'mutation: TEMP and TMP set per file on Windows').toBe(platform === 'win32' ? run : fileRoot)
    expect(env.TMP, 'mutation: TMP left out').toBe(env.TEMP)
    expect(env.GIT_CEILING_DIRECTORIES, 'mutation: the per-file setup overrides the ceiling of the global setup').toBe('from-the-global-setup')
  })

  it('stops git at the ceiling above a folder, and finds the repository without it', () => {
    const repo = realpathSync.native(folder())
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' })
    const probe = join(repo, 'run', 'probe')
    mkdirSync(probe, { recursive: true })
    const env = { ...process.env }
    delete env.GIT_CEILING_DIRECTORIES
    expect(visibleRepository(probe, env)?.replace(/\\/g, '/')).toBe(repo.replace(/\\/g, '/'))
    expect(visibleRepository(probe, { ...env, GIT_CEILING_DIRECTORIES: join(repo, 'run') }), 'mutation: visibleRepository ignores what git says').toBeNull()
  })

  it('drops the variables that would point a test at another project or repository', () => {
    const env: NodeJS.ProcessEnv = { RSCT_PROJECT_ROOT: '/p', claude_project_dir: '/c', GIT_DIR: '/g', GIT_WORK_TREE: '/w', GIT_INDEX_FILE: '/i', GIT_OBJECT_DIRECTORY: '/o', GIT_COMMON_DIR: '/m', PATH: '/bin' }
    scrubEnv(env)
    expect(env, 'mutation: a variable left out of the scrub list, or matched case-sensitively').toEqual({ PATH: '/bin' })
  })

  it.runIf(WINDOWS_BASH)('mounts /tmp for Git Bash at the run folder or outside it, never at the folder of one test file', () => {
    const canonical = (path: string): string => {
      let real = path
      try {
        real = realpathSync.native(path)
      } catch {}
      return real.replace(/[\\/]+$/, '').toLowerCase()
    }
    const mapped = execFileSync(bashBin(), ['-c', 'cygpath -w /tmp'], { encoding: 'utf8' }).trim()
    const tmp = canonical(mapped)
    const run = canonical(process.env.RSCT_TEST_RUN ?? '')
    expect(tmp === run || !tmp.startsWith(`${run}\\`), `mutation: TEMP and TMP set per file on Windows (/tmp is ${mapped})`).toBe(true)
  })
})
