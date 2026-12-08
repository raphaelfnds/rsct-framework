import { describe, it, expect } from 'vitest'
import { basename, resolve } from 'node:path'
import { judgeCommand, type AliasResolver, type JudgeOptions, type ShellDialect } from '../../src/lib/terminal-guard.js'
import type { PackageLister, PackageReader } from '../../src/lib/package-scripts.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const ROOT = resolve('/virtual/launch')

function memoryFs(tree: Record<string, string | null>): { readPackage: PackageReader; listPackages: PackageLister } {
  const entries = new Map<string, string | null>()
  for (const [rel, text] of Object.entries(tree)) entries.set(resolve(ROOT, rel), text)
  return {
    readPackage: (p) => {
      const key = resolve(p)
      if (!entries.has(key)) return { kind: 'missing' }
      const text = entries.get(key)
      return text === null || text === undefined ? { kind: 'unreadable', reason: `${key} is not a regular file` } : { kind: 'text', text }
    },
    listPackages: (root, file) => ({
      files: [...entries.keys()].filter((k) => basename(k) === file && entries.get(k) !== null && k.startsWith(resolve(root))),
      complete: true,
    }),
  }
}

const pkg = (scripts: Record<string, string>): string => JSON.stringify({ name: 'p', scripts })
const BAD = memoryFs({ '.git': null, 'package.json': pkg({ x: 'git push', test: 'git push', tidy: 'echo ok' }) })
const SAFE = memoryFs({ '.git': null, 'package.json': pkg({ x: 'echo hi', test: 'echo hi' }) })
const MONO = memoryFs({
  '.git': null,
  'package.json': pkg({ x: 'echo hi', test: 'echo hi' }),
  'packages/a/package.json': pkg({ x: 'git push' }),
  'packages/b/package.json': pkg({ x: 'echo b' }),
})
const NESTED = memoryFs({ '.git': null, 'package.json': pkg({ outer: 'setsid npm run inner', inner: 'git push' }) })

type Fs = { readPackage: PackageReader; listPackages: PackageLister }
const judge = (command: string, fs: Fs, dialect: ShellDialect = 'bash', more: JudgeOptions = {}) =>
  judgeCommand(command, { dialect, cwd: ROOT, resolveAlias: NO_ALIASES, ...fs, ...more })
const withDb = (command: string, dialect: ShellDialect = 'bash') => judgeCommand(command, { dialect, resolveAlias: NO_ALIASES, database: true })

const PUSH = /`git push` from the terminal is refused/
const UNREAD = /cannot confirm the statement only reads/

describe('terminal guard — a package script run through a launcher, a watcher or a script runner', () => {
  it.each<[string, ShellDialect]>([
    ['watch -n 10 npm run x', 'bash'],
    ['watch -x npm run x', 'bash'],
    ['npx concurrently "npm run x"', 'bash'],
    ['npx concurrently "npm run x"', 'powershell'],
    ['npx nodemon --exec "npm run x"', 'bash'],
    ['pm2 start "npm run x"', 'bash'],
    ['tmux new-session -d "npm run x"', 'bash'],
    ['screen -dmS w npm run x', 'bash'],
    ['setsid -f npm run x', 'bash'],
    ['flock /tmp/l npm run x', 'bash'],
    ['unbuffer npm run x', 'bash'],
    ['caffeinate -i npm run x', 'bash'],
    ['chronic npm run x', 'bash'],
    ['pkexec --user u npm run x', 'bash'],
    ['runuser -u u -- npm run x', 'bash'],
    ['firejail --noprofile npm run x', 'bash'],
    ['faketime "2020-01-01" npm run x', 'bash'],
    ['nvm exec npm run x', 'bash'],
    ['nvm exec 18 npm run x', 'bash'],
    ['mise exec node@20 -- npm run x', 'bash'],
    ['op run --env-file .env -- npm run x', 'bash'],
    ['direnv exec . npm run x', 'bash'],
    ['aws-vault exec prof -- npm run x', 'bash'],
    ['aws-vault exec prof npm run x', 'bash'],
    ['setsid nice -n 5 setsid npm run x', 'bash'],
    ['find . -maxdepth 0 -exec npm run x \\;', 'bash'],
    ['find . -maxdepth 0 -exec find . -maxdepth 0 -exec npm run x \\; \\;', 'bash'],
    ['parallel npm run ::: x tidy', 'bash'],
    ['parallel "npm run {}" ::: x', 'bash'],
  ])('refuses %s when the script it runs is refused (%s)', (command, dialect) => {
    const v = judge(command, BAD, dialect)
    expect(v.verdict === 'deny' && v.reason).toMatch(PUSH)
  })

  it.each([
    'watch -n 10 npm run x',
    'npx concurrently "npm:x" "npm:test"',
    'run-s t*',
    'setsid npm run x',
    'find . -name package.json -execdir npm run x \\;',
    'parallel echo ::: a b',
    'caffeinate -t 3600',
    'flock 9',
    'watch -n 1 ls',
    'npm pkg set scripts.y="npm run x"',
  ])('allows %s when every script it runs is allowed', (command) => {
    expect(judge(command, SAFE).verdict).toBe('allow')
  })

  it('reads a command passed to flock, runuser or mise as text, and refuses one built from a variable', () => {
    expect(judge('flock /tmp/l -c "npm run x"', BAD).verdict).toBe('deny')
    expect(judge('runuser -l u -c "npm run x"', BAD).verdict).toBe('deny')
    expect(judge('mise exec -c "npm run x"', BAD).verdict).toBe('deny')
    const v = judge('flock /tmp/l -c "$CMD"', SAFE)
    expect(v.verdict === 'deny' && v.reason).toMatch(/a command passed to flock from a variable or a substitution cannot be read/)
  })

  it('runs a direnv command in the folder it names', () => {
    expect(judge('direnv exec packages/a npm run x', MONO).verdict).toBe('deny')
    expect(judge('direnv exec packages/b npm run x', MONO).verdict).toBe('allow')
  })

  it('refuses parallel when it runs commands it reads from a file, or from a pipe', () => {
    const file = judge('parallel -j 2 :::: cmds.txt', SAFE)
    expect(file.verdict === 'deny' && file.reason).toMatch(/runs commands it reads from a file/)
    expect(judge('cat cmds.txt | parallel', SAFE).verdict).toBe('deny')
    expect(judge('parallel', SAFE).verdict).toBe('allow')
  })
})

describe('terminal guard — npm-run-all, run-s, run-p and concurrently name package scripts', () => {
  it.each(['run-s x', 'run-p --max-parallel 2 x', 'npx npm-run-all x tidy', 'npm-run-all -p "t*"', 'run-s t*', 'run-s {x,y}', 'npm-run-all "t?st"', 'concurrently "npm:x"', 'concurrently npm:t*', 'concurrently "yarn:x"'])(
    'refuses %s when a script it names is refused',
    (command) => {
      const v = judge(command, BAD)
      expect(v.verdict === 'deny' && v.reason).toMatch(PUSH)
    },
  )

  it('allows a pattern that matches no refused script', () => {
    expect(judge('run-s "ti*"', BAD).verdict).toBe('allow')
  })

  it('refuses a script name built from a variable', () => {
    const v = judge('npx run-s "$T"', SAFE)
    expect(v.verdict === 'deny' && v.reason).toMatch(/a package script named by a variable or a substitution cannot be read/)
  })
})

describe('terminal guard — a package script run in a folder the guard cannot tell', () => {
  it.each<[string, ShellDialect]>([
    ['cd "$X"; npm run x', 'bash'],
    ['for d in packages/*; do (cd "$d" && npm run x); done', 'bash'],
    ['pushd "$d" && npm run x', 'bash'],
    ['Set-Location $d; npm run x', 'powershell'],
    ['find packages -name package.json -execdir npm run x +', 'bash'],
    ['find "$R" -name package.json -execdir npm run x \\;', 'bash'],
    ['direnv exec "$D" npm run x', 'bash'],
  ])('reads every package under the folder the line starts in: %s (%s)', (command, dialect) => {
    const v = judge(command, MONO, dialect)
    expect(v.verdict === 'deny' && v.reason).toMatch(PUSH)
  })

  it('allows the same lines when no package under the start folder runs a refused script', () => {
    expect(judge('cd "$X"; npm run x', SAFE).verdict).toBe('allow')
    expect(judge('cd packages/b && npm run x', MONO).verdict).toBe('allow')
  })

  it('refuses when the start folder holds more package files than the guard reads', () => {
    const v = judge('cd "$X"; npm run x', { ...SAFE, listPackages: () => ({ files: [], complete: false }) })
    expect(v.verdict === 'deny' && v.reason).toMatch(/runs a package script in a folder the guard cannot tell/)
  })

  it('does not count the package file find only names as a write before its own -execdir run', () => {
    expect(judge('find . -name package.json -execdir npm run x \\;', SAFE).verdict).toBe('allow')
  })
})

describe('terminal guard — a program written as another program’s argument', () => {
  it.each([
    ['infisical run -- psql -c "DELETE FROM users"'],
    ['infisical run -- mysql -e "DELETE FROM users"'],
    ['concurrently "psql -c \\"DELETE FROM users\\""'],
    ['op run -- psql -c "DELETE FROM users"'],
    ['find . -name "*.sql" -exec psql app -f {} \\;'],
    ['git -c core.pager="psql -c \\"DELETE FROM users\\"" log'],
  ])('refuses %s with database rules on', (command) => {
    expect(withDb(command).verdict).toBe('deny')
  })

  it.each([
    'echo y | docker stop mysql',
    'docker logs mysql --since 5m',
    'docker run --name mysql -e MYSQL_ROOT_PASSWORD=x -d mysql:8',
    'journalctl -u mysql -e',
    'which dropdb',
    'command -v createdb',
    'man dropdb',
    'tldr pg_restore -d',
    "awk '{print $3}' notes.txt",
    'notify-send "it is done"',
    'go run ./cmd migrate up',
    'setsid psql app',
  ])('allows %s with database rules on', (command) => {
    expect(withDb(command).verdict).toBe('allow')
  })

  it('carries the input of the line into the launched program', () => {
    expect(withDb('cat x.sql | setsid psql app').verdict).toBe('deny')
    expect(withDb('setsid psql app < x.sql').verdict).toBe('deny')
    expect(withDb('watch -n 5 psql app < x.sql').verdict).toBe('deny')
    expect(withDb('cat x.sql | parallel --pipe psql app').verdict).toBe('deny')
  })

  it('reads a git configuration value that git runs as a command', () => {
    expect(judge("git -c core.fsmonitor='npm run x' status", BAD).verdict).toBe('deny')
    expect(judge('git config user.email "$EMAIL"', BAD).verdict).toBe('allow')
  })

  it('reads the program a launcher runs after its own options and positionals, with the input of the line', () => {
    expect(withDb('cat x.sql | nvm exec 18 psql app').verdict).toBe('deny')
    expect(withDb('mise exec node@20 -- psql app < x.sql').verdict).toBe('deny')
    expect(withDb('op run --env-file .env -- psql app < x.sql').verdict).toBe('deny')
  })

  it('reads a program named as an argument without the input of the line', () => {
    const fs = memoryFs({ '.git': null, 'package.json': pkg({ load: 'psql app' }) })
    expect(judge('cat x.sql | xyz npm run load', fs, 'bash', { database: true }).verdict).toBe('allow')
    expect(judge('cat x.sql | npm run load', fs, 'bash', { database: true }).verdict).toBe('deny')
  })

  it('keeps a package write read in an argument out of the next command', () => {
    expect(judge('xyz npm pkg set scripts.y=a; npm run x', SAFE).verdict).toBe('allow')
    expect(judge('npm pkg set scripts.y=a; npm run x', SAFE).verdict).toBe('deny')
  })

  it('leaves the arguments of a package manager to the manager reading', () => {
    expect(judge('npm run tidy -- "npm run x"', BAD).verdict).toBe('allow')
  })

  it('refuses a script runner named as an argument', () => {
    expect(judge('xyz run-s x', BAD).verdict).toBe('deny')
  })

  it('allows a PowerShell Write- cmdlet that only prints a command', () => {
    expect(judge('Write-Verbose "npm run x"', BAD, 'powershell').verdict).toBe('allow')
  })

  it('reads -execdir runs only under the roots find walks', () => {
    expect(judge('find packages/b -name package.json -execdir npm run x \\;', MONO).verdict).toBe('allow')
  })

  it('allows a word that only names the home folder before a command', () => {
    expect(judge('~ npm run x', BAD).verdict).toBe('allow')
  })
})

describe('terminal guard — the reading of today keeps its reason', () => {
  it('gives the reason of a refusal the guard already made, even when a launcher reading refuses earlier in the line', () => {
    const v = judge('setsid npm run x; git commit -m m', BAD)
    expect(v.verdict === 'deny' && v.reason).toMatch(/^`git commit` from the terminal is refused/)
  })

  it('names the outer package script when a launcher inside it runs a refused script', () => {
    const v = judge('npm run outer', NESTED)
    expect(v.verdict === 'deny' && v.reason).toMatch(/script 'outer' that this command runs is refused .*script 'inner' that this command runs is refused/)
  })
})
