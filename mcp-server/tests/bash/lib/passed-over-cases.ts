import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface PassedOverFixture {
  project: string
  env: Record<string, string>
  unusedAt: string | null
  gitRefused?: string
  restore?: () => void
}

export interface PassedOverCase {
  name: string
  mutation: string
  when: boolean
  build: (box: string) => PassedOverFixture
}

const POSIX = process.platform !== 'win32'
const ROOT = process.getuid?.() === 0

function init(dir: string): void {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' })
}

function slash(p: string): string {
  return p.replace(/\\/g, '/')
}

function emptyGitInside(box: string): { outer: string; inner: string } {
  const outer = join(box, 'outer')
  init(outer)
  const inner = join(outer, 'inner')
  mkdirSync(join(inner, '.git'), { recursive: true })
  mkdirSync(join(inner, 'src'))
  return { outer, inner }
}

function emptyGitAbove(box: string): { top: string; here: string } {
  const top = join(box, 'top')
  mkdirSync(join(top, '.git'), { recursive: true })
  const here = join(top, 'pkg', 'app')
  mkdirSync(here, { recursive: true })
  return { top, here }
}

export const PASSED_OVER_CASES: PassedOverCase[] = [
  {
    name: 'an empty .git folder inside a repository',
    mutation: 'the answer of git taken without looking at the .git on the way',
    when: true,
    build: (box) => {
      const { inner } = emptyGitInside(box)
      return { project: inner, env: {}, unusedAt: slash(inner) }
    },
  },
  {
    name: 'a folder below an empty .git folder inside a repository',
    mutation: 'only the folder itself looked at',
    when: true,
    build: (box) => {
      const { inner } = emptyGitInside(box)
      return { project: join(inner, 'src'), env: {}, unusedAt: slash(inner) }
    },
  },
  {
    name: 'a .git without HEAD inside a repository',
    mutation: 'a .git git cannot use taken as the one it used',
    when: true,
    build: (box) => {
      const outer = join(box, 'outer')
      init(outer)
      const inner = join(outer, 'inner')
      init(inner)
      rmSync(join(inner, '.git', 'HEAD'))
      return { project: inner, env: {}, unusedAt: slash(inner) }
    },
  },
  {
    name: 'a .git git cannot read inside a repository',
    mutation: 'an unreadable .git taken as the one git used',
    when: POSIX && !ROOT,
    build: (box) => {
      const outer = join(box, 'outer')
      init(outer)
      const inner = join(outer, 'inner')
      init(inner)
      chmodSync(join(inner, '.git'), 0o000)
      return { project: inner, env: {}, unusedAt: slash(inner), restore: () => chmodSync(join(inner, '.git'), 0o755) }
    },
  },
  {
    name: 'a .git link that leads nowhere inside a repository',
    mutation: 'a broken link not counted as a .git on the way',
    when: POSIX,
    build: (box) => {
      const outer = join(box, 'outer')
      init(outer)
      const linked = join(outer, 'linked')
      mkdirSync(linked)
      symlinkSync(join(box, 'nowhere'), join(linked, '.git'))
      return { project: linked, env: {}, unusedAt: slash(linked) }
    },
  },
  {
    name: 'a .git FIFO inside a repository',
    mutation: 'a FIFO not counted as a .git on the way',
    when: POSIX,
    build: (box) => {
      const outer = join(box, 'outer')
      init(outer)
      const fifo = join(outer, 'fifo')
      mkdirSync(fifo)
      execFileSync('mkfifo', [join(fifo, '.git')])
      const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: fifo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
      if (git.status === 0 && git.stdout.trim() === realpathSync.native(outer)) return { project: fifo, env: {}, unusedAt: slash(fifo) }
      const refused = git.stderr.split('\n').find((line) => line.startsWith('fatal: ') && line.includes(join(realpathSync.native(fifo), '.git')))
      if (git.status === 128 && refused !== undefined) return { project: fifo, env: {}, unusedAt: null, gitRefused: refused }
      throw new Error(`git neither answered for ${outer} nor refused the FIFO: exit ${git.status}, ${git.stdout}${git.stderr}`)
    },
  },
  {
    name: 'GIT_DIR naming another repository from a folder with a .git of its own',
    mutation: 'a .git designating another folder than the one git used read as fine',
    when: true,
    build: (box) => {
      const outer = join(box, 'outer')
      init(outer)
      const own = join(box, 'own')
      init(own)
      return { project: own, env: { GIT_DIR: slash(join(outer, '.git')) }, unusedAt: slash(own) }
    },
  },
  {
    name: 'GIT_DIR and GIT_WORK_TREE with no .git on the way',
    mutation: 'reaching the top without a .git read as a failure',
    when: true,
    build: (box) => {
      const store = join(box, 'store.git')
      execFileSync('git', ['init', '-q', '--bare', store], { stdio: 'ignore' })
      const tree = join(box, 'tree')
      mkdirSync(join(tree, 'src'), { recursive: true })
      return { project: join(tree, 'src'), env: { GIT_DIR: slash(store), GIT_WORK_TREE: slash(tree) }, unusedAt: null }
    },
  },
  {
    name: 'a work tree above its .git folder, through core.worktree',
    mutation: 'the walk asked to reach the top before it accepts the .git it met',
    when: true,
    build: (box) => {
      const top = join(box, 'top')
      const holder = join(top, 'holder')
      init(holder)
      execFileSync('git', ['-C', holder, 'config', 'core.worktree', top], { stdio: 'ignore' })
      return { project: holder, env: {}, unusedAt: null }
    },
  },
  {
    name: 'a .git folder above the .git git used, below the top',
    mutation: 'the walk goes on past the .git git used',
    when: true,
    build: (box) => {
      const top = join(box, 'top')
      mkdirSync(join(top, '.git'), { recursive: true })
      const holder = join(top, 'holder')
      init(holder)
      execFileSync('git', ['-C', holder, 'config', 'core.worktree', top], { stdio: 'ignore' })
      return { project: holder, env: {}, unusedAt: null }
    },
  },
  {
    name: 'a .git link to the .git folder of another repository',
    mutation: 'a link to a folder not followed',
    when: POSIX,
    build: (box) => {
      const store = join(box, 'store')
      init(store)
      const here = join(box, 'here')
      mkdirSync(here)
      symlinkSync(join(store, '.git'), join(here, '.git'))
      return { project: here, env: {}, unusedAt: null }
    },
  },
  {
    name: 'a .git file whose line ends in CR LF',
    mutation: 'only LF cut from the end of the line',
    when: true,
    build: (box) => {
      const store = join(box, 'store')
      init(store)
      const here = join(box, 'here')
      mkdirSync(here)
      writeFileSync(join(here, '.git'), `gitdir: ${slash(join(store, '.git'))}\r\n`)
      return { project: here, env: {}, unusedAt: null }
    },
  },
  {
    name: 'a .git in the folder itself, outside a repository',
    mutation: 'the folder itself not looked at outside a repository',
    when: true,
    build: (box) => {
      const here = join(box, 'here')
      mkdirSync(join(here, '.git'), { recursive: true })
      return { project: here, env: {}, unusedAt: slash(here) }
    },
  },
  {
    name: 'an empty .git above, outside a repository',
    mutation: 'no walk up on "not a git repository"',
    when: true,
    build: (box) => {
      const { top, here } = emptyGitAbove(box)
      return { project: here, env: {}, unusedAt: slash(top) }
    },
  },
  {
    name: 'a valid repository above, past the ceiling',
    mutation: 'a ceiling between the folder and a valid repository ignored',
    when: true,
    build: (box) => {
      mkdirSync(join(box, '.git'))
      const top = join(box, 'top')
      init(top)
      const here = join(top, 'pkg', 'app')
      mkdirSync(here, { recursive: true })
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(join(top, 'pkg')) }, unusedAt: null }
    },
  },
  {
    name: 'an empty .git above a ceiling git honours',
    mutation: 'the ceiling not looked at',
    when: true,
    build: (box) => {
      const { top, here } = emptyGitAbove(box)
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(join(top, 'pkg')) }, unusedAt: null }
    },
  },
  {
    name: 'an empty .git in the folder of the ceiling',
    mutation: 'a ceiling at the folder with the .git not counted',
    when: true,
    build: (box) => {
      const { top, here } = emptyGitAbove(box)
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(top) }, unusedAt: null }
    },
  },
  {
    name: 'an empty .git between the folder and the ceiling',
    mutation: 'the probe free to climb past the folder it looks at',
    when: true,
    build: (box) => {
      const above = join(box, 'above')
      mkdirSync(above)
      writeFileSync(join(above, '.git'), 'not a gitfile\n')
      const middle = join(above, 'middle')
      mkdirSync(join(middle, '.git'), { recursive: true })
      const here = join(middle, 'pkg')
      mkdirSync(here)
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(above) }, unusedAt: slash(middle) }
    },
  },
  {
    name: 'a ceiling equal to the folder',
    mutation: 'a ceiling equal to the folder counted',
    when: true,
    build: (box) => {
      const top = join(box, 'top')
      mkdirSync(join(top, '.git'), { recursive: true })
      const here = join(top, 'pkg')
      mkdirSync(here)
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(here) }, unusedAt: slash(top) }
    },
  },
  {
    name: 'an empty entry before a ceiling',
    mutation: 'the entries after an empty one dropped',
    when: true,
    build: (box) => {
      const { top, here } = emptyGitAbove(box)
      return { project: here, env: { GIT_CEILING_DIRECTORIES: ['', slash(join(top, 'pkg'))].join(delimiter) }, unusedAt: null }
    },
  },
  {
    name: 'a relative ceiling',
    mutation: 'a relative entry resolved against the working folder',
    when: true,
    build: (box) => {
      const { top, here } = emptyGitAbove(box)
      return { project: here, env: { GIT_CEILING_DIRECTORIES: '..' }, unusedAt: slash(top) }
    },
  },
  {
    name: 'a ceiling spelled through a link',
    mutation: 'the ceiling compared by its spelling only',
    when: POSIX,
    build: (box) => {
      const { top, here } = emptyGitAbove(box)
      symlinkSync(join(top, 'pkg'), join(box, 'pkg-link'))
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(join(box, 'pkg-link')) }, unusedAt: null }
    },
  },
  {
    name: 'a .git above that git dies on, past the ceiling',
    mutation: 'a ceiling between the folder and a .git git dies on ignored',
    when: true,
    build: (box) => {
      const top = join(box, 'top')
      mkdirSync(top)
      writeFileSync(join(top, '.git'), 'not a gitfile\n')
      const here = join(top, 'pkg', 'app')
      mkdirSync(here, { recursive: true })
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(join(top, 'pkg')) }, unusedAt: null }
    },
  },
  {
    name: 'a repository above owned by another user, past the ceiling',
    mutation: 'a ceiling between the folder and a repository git refuses ignored',
    when: true,
    build: (box) => {
      const top = join(box, 'top')
      init(top)
      const here = join(top, 'pkg', 'app')
      mkdirSync(here, { recursive: true })
      return { project: here, env: { GIT_CEILING_DIRECTORIES: slash(join(top, 'pkg')), GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }, unusedAt: null }
    },
  },
]
