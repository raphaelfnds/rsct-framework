import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { judgeCommand, type AliasResolver, type JudgeOptions, type ShellDialect, type TerminalVerdict } from '../../src/lib/terminal-guard.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const BASH: ShellDialect = 'bash'
const PS: ShellDialect = 'powershell'
const roots: string[] = []

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-foreign-'))
  roots.push(dir)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true })
})

const PHPUNIT = (env: string): string => `<?xml version="1.0"?>\n<phpunit>\n  <php>\n${env}\n  </php>\n</phpunit>\n`
const COMPOSER = (scripts: Record<string, string>): string => JSON.stringify({ require: { 'laravel/framework': '^11.0' }, scripts })
const REAL_DB = project({
  'composer.json': COMPOSER({ t: 'php artisan test' }),
  artisan: '#!/usr/bin/env php\n',
  'phpunit.xml': PHPUNIT('    <env name="DB_CONNECTION" value="mysql"/>'),
})
const THROWAWAY = project({
  'composer.json': COMPOSER({ t: 'php artisan test', moved: 'cd missing-rsct; php artisan test', b: "bash -c 'php artisan test'" }),
  artisan: '#!/usr/bin/env php\n',
  'phpunit.xml': PHPUNIT('    <env name="DB_CONNECTION" value="sqlite" force="true"/>\n    <env name="DB_DATABASE" value=":memory:" force="true"/>'),
  'sub/.keep': '',
})
const MISSING = join(THROWAWAY, 'no-such-folder-rsct')
const NODE = project({ 'package.json': JSON.stringify({ name: 'x', scripts: { reset: 'prisma migrate reset --force', pub: 'git push' } }) })

function judge(command: string, dialect: ShellDialect, cwd: string, extra: Partial<JudgeOptions> = {}): TerminalVerdict {
  return judgeCommand(command, { dialect, cwd, resolveAlias: NO_ALIASES, database: true, ...extra })
}

function reasonOf(v: TerminalVerdict): string {
  return v.verdict === 'deny' ? v.reason : ''
}

const INSIDE_WSL = /^this test run is refused: it runs inside WSL /
const OVER_SSH = /^this test run is refused: it runs on another machine through ssh/
const COMPOSER_UNREAD = /^this composer script is refused: it runs (inside WSL|on another machine through ssh), where the guard cannot read the composer\.json/
const MISSING_FOLDER = /^this test run is refused: it runs after a change into .*, which the guard cannot find as a folder here/

describe('terminal guard — a Laravel test run inside wsl, a distro launcher, WSL\'s bash or ssh (#168)', () => {
  it.each([
    [BASH, THROWAWAY, 'wsl -e ./vendor/bin/phpunit'],
    [PS, THROWAWAY, 'wsl -e ./vendor/bin/phpunit'],
    [BASH, THROWAWAY, 'wsl php artisan test'],
    [PS, THROWAWAY, 'wsl -d Ubuntu -e ./vendor/bin/phpunit'],
    [BASH, THROWAWAY, 'wsl.exe -e php artisan test'],
    [BASH, REAL_DB, 'wsl -d Ubuntu -e bash -lc "cd ~/projects/app && ./vendor/bin/phpunit"'],
    [PS, REAL_DB, 'wsl -d Ubuntu -e bash -lc "cd ~/projects/app && ./vendor/bin/phpunit"'],
    [BASH, REAL_DB, 'wsl -d Ubuntu -e bash -lc "cd /home/u/projects/app && ./vendor/bin/phpunit"'],
    [PS, REAL_DB, 'wsl -d Ubuntu -e bash -lc "cd /home/u/projects/app && ./vendor/bin/phpunit"'],
    [BASH, THROWAWAY, 'wsl ~ -e bash -c "cd projects/app && ./vendor/bin/phpunit"'],
    [BASH, THROWAWAY, `wsl --cd "${THROWAWAY}" -e ./vendor/bin/phpunit`],
  ] as Array<[ShellDialect, string, string]>)('[%s] refuses a test run inside wsl, whatever folder it names: %s (reddens if wsl no longer marks its text as foreign)', (dialect, cwd, command) => {
    expect(reasonOf(judge(command, dialect, cwd))).toMatch(INSIDE_WSL)
  })

  it.each([
    [BASH, 'wslg.exe -e ./vendor/bin/phpunit'],
    [PS, 'wslg -e php artisan test'],
  ] as Array<[ShellDialect, string]>)('[%s] reads wslg as wsl: %s (reddens if wslg is not read as a runner)', (dialect, command) => {
    expect(reasonOf(judge(command, dialect, REAL_DB))).toMatch(INSIDE_WSL)
  })

  it.each(['wslg ~ npm run pub', 'wslg --cd ~ npm run reset'])('keeps reading the words after wslg as a command in this folder: %s (reddens if wslg skips the reading every other word gets)', (command) => {
    expect(reasonOf(judge(command, BASH, NODE))).toMatch(/^the package\.json script '(pub|reset)' that this command runs is refused/)
  })

  it.each([
    "wsl bash -c 'php artisan test'",
    "wsl -- bash -c 'php artisan test'",
    "wsl --cd /home/u/app bash -lc 'php artisan test'",
    "ubuntu run bash -c 'php artisan test'",
    "ubuntu -c bash -c 'php artisan test'",
  ])('reads the words after wsl or a distro launcher with their quotes kept: %s (reddens if the words are only joined with plain spaces)', (command) => {
    expect(reasonOf(judge(command, BASH, THROWAWAY))).toMatch(INSIDE_WSL)
  })

  it.each([
    [BASH, 'ubuntu run "cd /home/u/app && php artisan test"'],
    [PS, 'ubuntu2204.exe -c "php artisan test"'],
    [BASH, '/c/Windows/System32/bash.exe -c "cd /home/u/app && php artisan test"'],
    [PS, 'C:\\Windows\\Sysnative\\bash.exe -c "php artisan test"'],
    [PS, 'C:\\Windows\\System32\\..\\Sysnative\\bash.exe -c "php artisan test"'],
    [BASH, '/c/Windows//System32/bash.exe -c "php artisan test"'],
    [BASH, 'ubuntu <<< "php artisan test"'],
  ] as Array<[ShellDialect, string]>)('[%s] refuses a test run through a distro launcher or an explicit WSL bash: %s (reddens if launchers or System32 bash are not marked foreign)', (dialect, command) => {
    expect(reasonOf(judge(command, dialect, THROWAWAY))).toMatch(INSIDE_WSL)
  })

  it.each(['bash -c "php artisan test"', 'cmd /c "bash -c \'php artisan test\'"'])('on a Windows host, reads a bare bash started from PowerShell as WSL\'s bash: %s (reddens if the Windows host is not consulted)', (command) => {
    expect(reasonOf(judge(command, PS, THROWAWAY, { platform: 'win32' }))).toMatch(INSIDE_WSL)
    expect(judge(command, PS, THROWAWAY, { platform: 'linux' })).toEqual({ verdict: 'allow' })
  })

  it('on a Windows host, reads a bare bash in a package script started from PowerShell as WSL\'s bash (reddens if guessed readings ignore the hook\'s shell)', () => {
    expect(reasonOf(judge('composer b', PS, THROWAWAY, { platform: 'win32' }))).toMatch(/script 'b' that this command runs is refused .*it runs inside WSL /)
  })

  it.each(['bash -c "php artisan test"', 'cmd //c "bash -c \'php artisan test\'"', 'composer b'])('on a Windows host, keeps a bare bash started from Git Bash as Git Bash\'s own: %s (reddens if every bare bash in a guessed reading is read as WSL\'s)', (command) => {
    expect(judge(command, BASH, THROWAWAY, { platform: 'win32' })).toEqual({ verdict: 'allow' })
  })

  it('reads PowerShell\'s bash ~ as WSL\'s bash on any host (reddens if bash ~ is not marked foreign)', () => {
    expect(reasonOf(judge('bash ~ -c "php artisan test"', PS, THROWAWAY, { platform: 'linux' }))).toMatch(INSIDE_WSL)
  })

  it.each([
    [REAL_DB, "ssh dev 'cd /var/www/app && ./vendor/bin/phpunit'"],
    [REAL_DB, `ssh dev "cd '${THROWAWAY}'; php artisan test"`],
    [REAL_DB, `ssh h "cd '${THROWAWAY}' & php artisan test"`],
    [REAL_DB, `ssh h "pushd '${THROWAWAY}' & php artisan test"`],
    [THROWAWAY, 'ssh staging "php artisan test"'],
  ])('refuses a test run inside ssh, whatever folder it names: %s %s (reddens if ssh no longer marks its text as foreign)', (cwd, command) => {
    expect(reasonOf(judge(command, BASH, cwd))).toMatch(OVER_SSH)
  })

  it.each(['wsl -e ssh dev "php artisan test"', 'ssh dev "wsl -e php artisan test"'])('gives the ssh reason whichever of wsl and ssh runs the other: %s (reddens if the weaker marker wins)', (command) => {
    expect(reasonOf(judge(command, BASH, THROWAWAY))).toMatch(OVER_SSH)
  })

  it.each([
    [BASH, 'wsl -e ./vendor/bin/phpunit --version'],
    [BASH, 'wsl --cd ~ ls'],
    [BASH, 'ssh dev uptime'],
    [PS, 'wsl -e ls -la'],
  ] as Array<[ShellDialect, string]>)('[%s] still allows what is not a test run: %s (reddens if the marker refuses commands that are not test runs)', (dialect, command) => {
    expect(judge(command, dialect, THROWAWAY)).toEqual({ verdict: 'allow' })
  })

  it('still allows a test run inside wsl when database_test_guard is off (reddens if the marker is checked before the switch)', () => {
    expect(judge('wsl -e ./vendor/bin/phpunit', BASH, REAL_DB, { databaseTestGuard: false })).toEqual({ verdict: 'allow' })
  })
})

describe('terminal guard — a composer script inside wsl or ssh whose composer.json cannot be read (#168)', () => {
  it.each([
    'ssh dev composer t',
    'wsl ~ -e composer t',
    'wsl --cd . -e composer t',
    'wsl -d Ubuntu -e bash -c "cd /home/u/app && composer t"',
    'wsl -e composer -d /no-such-root-rsct/app t',
    'wsl -e bash -c \'composer -d "$APP" t\'',
  ])('refuses %s (reddens if a composer script run there is judged from a composer.json the guard did not read)', (command) => {
    expect(reasonOf(judge(command, BASH, REAL_DB))).toMatch(COMPOSER_UNREAD)
  })

  it('refuses a composer script inside wsl whose composer.json it reads, by the test run the script holds (reddens if the marker is lost inside package scripts)', () => {
    expect(reasonOf(judge('wsl -e composer t', BASH, THROWAWAY))).toMatch(/script 't' that this command runs is refused .*it runs inside WSL /)
  })

  it.each([BASH, PS] as ShellDialect[])('[%s] does not reuse the verdict of the same script judged outside wsl in the same command (reddens if the marker is left out of the memo keys)', (dialect) => {
    expect(reasonOf(judge('cmd /c "composer t" & wsl -e composer t', dialect, THROWAWAY))).toMatch(/script 't' that this command runs is refused .*it runs inside WSL /)
  })

  it('does not reuse the verdict of a composer call read as an argument at the same depth outside wsl (reddens if the marker is left out of the word memo key)', () => {
    expect(reasonOf(judge('bash -c "foo composer t"; wsl -e foo composer t', BASH, THROWAWAY))).toMatch(/script 't' that this command runs is refused .*it runs inside WSL /)
  })

  it.each(['ssh dev composer install', 'ssh prod "cd /srv/app && composer install --no-dev"', 'wsl ~ -e composer dump-autoload'])('keeps allowing %s, which names no script (reddens if event scripts count as a named script)', (command) => {
    expect(judge(command, BASH, THROWAWAY)).toEqual({ verdict: 'allow' })
  })
})

describe('terminal guard — a test run after a change into a folder that does not exist (#168, D4)', () => {
  it.each([
    [BASH, `cd "${MISSING}"; ./vendor/bin/phpunit`],
    [PS, `cd "${MISSING}"; ./vendor/bin/phpunit`],
    [BASH, `cd "${MISSING}" || true; php artisan test`],
    [BASH, 'cd ~/no-such-folder-rsct; php artisan test'],
  ] as Array<[ShellDialect, string]>)('[%s] refuses %s from a real-database project (reddens if the folder is not checked to exist)', (dialect, command) => {
    expect(reasonOf(judge(command, dialect, REAL_DB))).toMatch(MISSING_FOLDER)
  })

  it('refuses a test run after a change into a file, which fails like a missing folder (reddens if only a missing path is refused)', () => {
    expect(reasonOf(judge(`cd "${join(THROWAWAY, 'artisan')}"; php artisan test`, BASH, THROWAWAY))).toMatch(MISSING_FOLDER)
  })

  it('checks a path whose segment is a one-letter drive, which no provider drive is (reddens if every segment ending in a colon is skipped)', () => {
    expect(reasonOf(judge('cd q:/no-such-folder-rsct; php artisan test', BASH, THROWAWAY))).toMatch(MISSING_FOLDER)
  })

  it.each([
    [BASH, `cd "${THROWAWAY}" && php artisan test`],
    [PS, `Set-Location "${THROWAWAY}"; php artisan test`],
    [BASH, 'cd sub && cd .. && php artisan test'],
  ] as Array<[ShellDialect, string]>)('[%s] allows %s, whose folder exists (reddens if a folder that exists reads as missing)', (dialect, command) => {
    const cwd = command.startsWith('cd sub') ? THROWAWAY : REAL_DB
    expect(judge(command, dialect, cwd)).toEqual({ verdict: 'allow' })
  })

  it('does not check folders a package script changes into, which the guard only guesses (reddens if package-script readings are checked)', () => {
    expect(judge('composer moved', BASH, THROWAWAY)).toEqual({ verdict: 'allow' })
  })

  it('does not read a PowerShell provider drive as a missing folder (reddens if Set-Location env: is checked as a folder)', () => {
    const reason = reasonOf(judge('Set-Location env:; php artisan test', PS, THROWAWAY))
    expect(reason).toMatch(/a change into the env: drive lets later commands set environment variables/)
    expect(reason).not.toMatch(MISSING_FOLDER)
  })
})
