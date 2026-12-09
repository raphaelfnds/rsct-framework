import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { judgeCommand, type AliasResolver, type ShellDialect, type TerminalVerdict } from '../../src/lib/terminal-guard.js'
import { decideTerminal } from '../../src/lib/terminal-guard-hook.js'
import type { PackageLister, PackageReader } from '../../src/lib/package-scripts.js'
import { DENY_CMD_FOR_F } from '../../src/lib/cmd-reading.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const r = String.raw
const roots: string[] = []

function dir(files: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), 'rsct-cmd-'))
  roots.push(d)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(d, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return d
}

afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true })
})

const LARAVEL_COMPOSER = JSON.stringify({ require: { 'laravel/framework': '^11.0' } })
const PHPUNIT = (env: string): string => `<?xml version="1.0"?>\n<phpunit>\n  <php>\n${env}\n  </php>\n</phpunit>\n`
const laravel = (env: string): string => dir({ 'composer.json': LARAVEL_COMPOSER, artisan: '#!/usr/bin/env php\n', 'phpunit.xml': PHPUNIT(env), 'vendor/bin/phpunit': '' })
const REAL_DB = laravel('    <env name="DB_CONNECTION" value="mysql"/>')
const THROWAWAY = laravel('    <env name="DB_CONNECTION" value="sqlite" force="true"/>\n    <env name="DB_DATABASE" value=":memory:" force="true"/>')
const PLAIN = dir()

const judge = (command: string, dialect: ShellDialect, cwd = PLAIN): TerminalVerdict =>
  judgeCommand(command, { dialect, cwd, resolveAlias: NO_ALIASES, database: true })

const PS: ShellDialect = 'powershell'
const BASH: ShellDialect = 'bash'

const REFUSED_DATABASE: Array<[ShellDialect, string, string]> = [
  [PS, r`cmd /c C:\pgsql\bin\psql.exe -c "DELETE FROM users"`, 'the cmd reading is dropped'],
  [PS, r`cmd.exe /c C:\pgsql\bin\psql.exe -c "DELETE FROM users"`, 'the cmd reading is dropped'],
  [PS, r`C:\Windows\System32\cmd.exe /c C:\pgsql\bin\psql.exe -c "DELETE FROM users"`, 'the cmd reading is dropped'],
  [PS, r`cmd /c C:\mysql\bin\mysql.exe -e "DROP TABLE users"`, 'the cmd reading is dropped'],
  [PS, r`cmd /c C:\php\php.exe artisan migrate:fresh`, 'the cmd reading is dropped'],
  [PS, r`cmd /cpsql -c "DELETE FROM users"`, 'the switch regex goes back to an exact /c'],
  [PS, r`cmd /c p^s^q^l -c "DELETE FROM users"`, 'caret handling is dropped'],
  [PS, r`cmd /c php ar^tisan migrate:fresh`, 'caret handling is dropped'],
  [PS, r`cmd /c sql^cmd -Q "DROP TABLE users"`, 'caret handling is dropped'],
  [PS, r`cmd /c call psql -c "DELETE FROM users"`, 'call is no longer unwrapped'],
  [PS, r`cmd /c start /b psql -c "DELETE FROM users"`, 'start is no longer unwrapped'],
  [PS, r`cmd /c start "" psql -c "DELETE FROM users"`, 'start is no longer unwrapped'],
  [PS, r`cmd /c if 1==1 psql -c "DELETE FROM users"`, 'the if condition parser is dropped'],
  [PS, r`cmd /c if exist x psql -c "DELETE FROM users"`, 'the if condition parser is dropped'],
  [PS, r`cmd /c @psql -c "DELETE FROM users"`, '@ is no longer stripped'],
  [PS, r`cmd /c 'psql;-c "DELETE FROM users"'`, 'the program word is no longer cut at ; (V12)'],
  [PS, r`cmd /c "set P=psql&& call %P% -c "DELETE FROM users""`, 'the variable reading is dropped'],
  [PS, r`cmd /v:on /c "set P=psql&& !P! -c "DELETE FROM users""`, 'the variable reading is dropped'],
  [PS, r`cmd /c "%A B% -c "DELETE FROM users""`, 'variables are matched per word instead of before tokenizing (V4)'],
  [PS, r`cmd psql -c "DELETE FROM users"`, 'the reading without a switch is dropped (V1)'],
  [PS, r`Start-Process cmd -ArgumentList '/c C:\pgsql\bin\psql.exe -c "DELETE FROM users"'`, 'the cmd reading is dropped'],
  [PS, r`Start-Process php -ArgumentList 'C:\app\artisan migrate:fresh'`, 'Start-Process strings are split only as bash'],
  [PS, r`Start-Process powershell -ArgumentList '-Command C:\pgsql\bin\psql.exe -c "DELETE FROM users"'`, 'Start-Process strings are split only as bash'],
  [BASH, r`cmd //c 'C:\pgsql\bin\psql.exe -c "DELETE FROM users"'`, 'the cmd reading is dropped'],
  [BASH, r`cmd <<< 'psql -c "DELETE FROM users"'`, 'stdin bodies are no longer read as cmd commands'],
  [BASH, r`cmd <<< '"C:\Program Files\PostgreSQL\16\bin\psql.exe" -c "DELETE FROM users"'`, 'stdin lines get the /c quote rule'],
  [BASH, r`"$COMSPEC" //c 'p^sql -c "DELETE FROM users"'`, 'the ComSpec rule is dropped (V7)'],
  [BASH, r`ssh winhost 'C:\pgsql\bin\psql.exe -c "DELETE FROM users"'`, 'ssh text is read only as bash'],
]

const REFUSED_GIT: Array<[ShellDialect, string, string]> = [
  [PS, r`cmd /cgit commit -m x`, 'the switch regex goes back to an exact /c'],
  [PS, r`Start-Process powershell -ArgumentList '-Command C:\Git\cmd\git.exe commit -m x'`, 'Start-Process strings are split only as bash'],
  [BASH, r`cmd //cgit commit -m x`, 'the switch regex goes back to an exact /c'],
  [BASH, r`cmd <<< 'git commit -m x'`, 'stdin bodies are no longer read as cmd commands'],
  [BASH, "cmd <<'EOF'\ngit commit -m x\nEOF", 'stdin bodies are no longer read as cmd commands'],
  [BASH, r`ssh winhost 'g^it push'`, 'ssh text is no longer read as cmd'],
]

const REFUSED_CARET: Array<[ShellDialect, string, string]> = [
  [PS, r`cmd /c g^it commit -m x`, 'the strict reading stops refusing a caret'],
  [PS, r`cmd /c git c^ommit -m x`, 'the strict reading stops refusing a caret'],
  [PS, r`cmd /c git^ commit -m x`, 'the strict reading stops refusing a caret'],
  [PS, r`cmd /c "g^it commit -m x"`, 'the strict reading stops refusing a caret'],
  [PS, r`cmd /c g^h pr merge 1`, 'the strict reading stops refusing a caret'],
  [PS, r`cmd --% /c g^it commit -m x`, 'the strict reading stops refusing a caret'],
  [PS, r`cmd /c start /d C:\x /b g^it push`, 'the strict reading stops refusing a caret'],
  [PS, r`Start-Process cmd -ArgumentList '/c g^it commit -m x'`, 'the Start-Process string is no longer read as cmd'],
  [PS, r`& $env:ComSpec /c g^it commit -m x`, 'both ComSpec rules are dropped'],
  [BASH, r`cmd //c 'g^it commit -m x'`, 'the strict reading stops refusing a caret'],
  [BASH, r`"$COMSPEC" //c 'g^it commit -m x'`, 'both ComSpec rules are dropped'],
  [BASH, r`cmd <<< 'echo disable^AllHooks'`, 'the strict reading stops refusing a caret'],
]

const REFUSED_PERCENT: Array<[ShellDialect, string]> = [
  [PS, r`cmd /c if %ERRORLEVEL%==0 echo ok`],
  [PS, r`cmd /c for %i in (a b) do echo %i`],
]

const STILL_REFUSED: Array<[ShellDialect, string]> = [
  [PS, r`cmd /c psql -c "DELETE FROM users"`],
  [PS, r`cmd /s /c "psql -c "DELETE FROM users""`],
  [PS, r`cmd /d /c psql -c "DELETE FROM users"`],
  [PS, r`cmd /k psql -c "DELETE FROM users"`],
  [PS, r`cmd /c (psql -c "DELETE FROM users")`],
  [PS, r`cmd /c mysql -e "DROP TABLE users"`],
  [PS, r`cmd /c sqlcmd -Q "DROP TABLE users"`],
  [PS, r`cmd /c php artisan migrate:fresh`],
  [PS, r`cmd /c "psql -c ""DELETE FROM users"" & echo"`],
  [PS, r`'psql -c "DELETE FROM users"' | cmd`],
  [BASH, r`cmd //c 'echo x & psql -c "DELETE FROM users"'`],
  [BASH, r`echo 'psql -c "DELETE FROM users"' | cmd`],
  [PS, r`cmd /c C:\Git\cmd\git.exe commit -m x`],
  [PS, r`cmd /c git commit -m x`],
  [PS, r`cmd /c call git commit -m x`],
  [PS, r`cmd /c start git push`],
  [PS, r`cmd /c "C:\Program Files\Git\cmd\git.exe" push`],
  [PS, r`cmd /c gi""t commit -m x`],
  [PS, r`cmd /c git.exe commit -m x`],
  [PS, r`cmd /r git commit -m x`],
  [PS, r`cmd /q/c git commit -m x`],
  [PS, r`cmd --% /c git commit -m x`],
  [PS, r`cmd /c gh pr merge 1`],
]

const ALLOWED: Array<[ShellDialect, string]> = [
  [PS, r`cmd /c C:\pgsql\bin\psql.exe -c "SELECT 1"`],
  [PS, r`cmd /c psql -c "SELECT 1"`],
  [PS, r`cmd /c dir`],
  [PS, r`cmd /c echo hello`],
  [PS, r`cmd /c type README.md`],
  [PS, r`cmd /c echo 100%`],
  [PS, r`cmd /c build.bat`],
  [PS, r`cmd /c start notepad`],
  [PS, r`cmd /c git status`],
  [PS, r`cmd /c set X=1`],
  [PS, r`'x' | cmd /c sort`],
  [BASH, r`cmd //c dir`],
  [BASH, r`echo cmd <<< 'g^it commit -m x'`],
  [BASH, r`echo ${'cmd '.repeat(64)}`],
  [BASH, r`ssh host ls`],
  [BASH, r`ssh winhost 'dir C:\x'`],
  [BASH, r`ssh winhost 'if %ERRORLEVEL%==0 echo ok'`],
  [BASH, r`ssh winhost 'for %i in (a b) do echo %i'`],
]

describe('terminal guard — cmd text read with cmd rules', () => {
  it.each(REFUSED_DATABASE)('[%s] refuses a database write through cmd syntax: %s (reddens if %s)', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('deny')
  })

  it.each(REFUSED_GIT)('[%s] refuses a gated git or gh verb through cmd syntax: %s (reddens if %s)', (dialect, command) => {
    const v = judge(command, dialect)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/git commit|git push|gh pr merge/)
  })

  it.each(REFUSED_CARET)('[%s] refuses a caret in text that is certainly cmd, with the strict reason: %s (reddens if %s)', (dialect, command) => {
    const v = judge(command, dialect)
    expect(v.verdict === 'deny' && v.reason).toMatch(/^cmd would read this text by rules the guard does not model \(a caret `\^`\)/)
  })

  it.each(REFUSED_PERCENT)('[%s] refuses cmd variables in text that is certainly cmd, an accepted new refusal: %s (reddens if the strict reading stops refusing two or more %%)', (dialect, command) => {
    const v = judge(command, dialect)
    expect(v.verdict === 'deny' && v.reason).toMatch(/^cmd would read this text by rules the guard does not model \(two or more `%`/)
  })

  it.each(STILL_REFUSED)('[%s] keeps refusing what 2.27.0 refused: %s', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('deny')
  })

  it.each(ALLOWED)('[%s] allows: %s', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('allow')
  })

  it('refuses for /f with a command set in text whose shell is not known, with its own reason (reddens if both for /f refusals are dropped)', () => {
    expect(judge(`ssh winhost "for /f %i in ('dir') do echo %i"`, BASH)).toEqual({ verdict: 'deny', reason: DENY_CMD_FOR_F })
  })

  it('refuses a mention of disableAllHooks hidden by a caret (reddens if the switch-key check stops running on cmd readings)', () => {
    const v = judge(r`ssh winhost 'echo disable^AllHooks'`, BASH)
    expect(v.verdict === 'deny' && v.reason).toMatch(/disableAllHooks/)
  })
})

describe('terminal guard — Laravel test runs through cmd', () => {
  it.each([
    [PS, r`cmd /c "vendor\bin\phpunit"`],
    [PS, r`cmd /c vendor\bin\phpunit`],
    [PS, r`cmd /c php vendor\bin\phpunit`],
    [PS, r`cmd /c call vendor\bin\phpunit`],
    [PS, r`cmd /c vendor\bin\phpunit.bat`],
    [BASH, r`cmd //c 'vendor\bin\phpunit'`],
  ] as Array<[ShellDialect, string]>)('[%s] refuses a test run against a real database: %s (reddens if the cmd reading is dropped)', (dialect, command) => {
    const v = judge(command, dialect, REAL_DB)
    expect(v.verdict === 'deny' && v.reason).toMatch(/throwaway test database/)
  })

  it.each([
    [PS, r`cmd /c "vendor\bin\phpunit"`],
    [PS, r`cmd /c vendor\bin\phpunit`],
    [PS, r`cmd /c php artisan test`],
  ] as Array<[ShellDialect, string]>)('[%s] allows a checked test run on a throwaway database: %s', (dialect, command) => {
    expect(judge(command, dialect, THROWAWAY).verdict).toBe('allow')
  })

  it('follows cd /d into the project it names (reddens if /d is no longer skipped)', () => {
    expect(judge(`cmd /c "cd /d ${REAL_DB} && vendor/bin/phpunit"`, PS, THROWAWAY).verdict).toBe('deny')
    const parent = dir({ 'composer.json': LARAVEL_COMPOSER, artisan: '', 'phpunit.xml': PHPUNIT('    <env name="DB_CONNECTION" value="mysql"/>'), 'sub/app/composer.json': LARAVEL_COMPOSER, 'sub/app/artisan': '', 'sub/app/phpunit.xml': PHPUNIT('    <env name="DB_CONNECTION" value="sqlite" force="true"/>\n    <env name="DB_DATABASE" value=":memory:" force="true"/>'), 'sub/app/vendor/bin/phpunit': '' })
    expect(judge(r`cmd /c "cd /d sub\app && vendor/bin/phpunit"`, PS, parent).verdict).toBe('allow')
  })

  it.runIf(process.platform === 'win32')('on Windows, follows cd /d into a throwaway project named by its full path and allows the test run', () => {
    expect(judge(`cmd /c "cd /d ${THROWAWAY} && vendor/bin/phpunit"`, PS, REAL_DB).verdict).toBe('allow')
  })

  it('runs a command started with start /d in that folder (reddens if start /d is no longer scoped)', () => {
    expect(judge(`cmd /c "start /d ${REAL_DB} /b vendor/bin/phpunit"`, PS, THROWAWAY).verdict).toBe('deny')
  })

  it.each([
    r`cmd /c "cd /d \\server\share & vendor/bin/phpunit"`,
    `cmd /c "cd /d ${THROWAWAY} extra & vendor/bin/phpunit"`,
    'cmd /c "D: & vendor/bin/phpunit"',
  ])('loses the folder when cmd may not change it as written, and refuses the test run: %s (reddens if the folder rules are dropped)', (command) => {
    const v = judge(command, PS, THROWAWAY)
    expect(v.verdict === 'deny' && v.reason).toMatch(/lost track of the folder/)
  })

  it.each([
    'cmd /c "cd D:foo & vendor/bin/phpunit"',
    'cmd /c "cd /d %W% & vendor/bin/phpunit"',
  ])('refuses a test run after a folder change it cannot follow: %s', (command) => {
    expect(judge(command, PS, THROWAWAY).verdict).toBe('deny')
  })

  it('follows a cmd folder written with backslashes on every OS (reddens if a Linux or macOS guard keeps the backslashes)', () => {
    const parent = dir({ 'sub/app/composer.json': LARAVEL_COMPOSER, 'sub/app/artisan': '', 'sub/app/phpunit.xml': PHPUNIT('    <env name="DB_CONNECTION" value="mysql"/>'), 'sub/app/vendor/bin/phpunit': '' })
    expect(judge(r`cmd /c "cd sub\app && vendor/bin/phpunit"`, BASH, parent).verdict).toBe('deny')
  })

  it.skipIf(process.platform === 'win32').each([
    r`cmd.exe /c 'cd /d C:\proj\real && php artisan test'`,
    r`cmd /c "cd \proj && php artisan test"`,
    r`cmd /c "pushd C:\proj & php artisan test"`,
  ])('on Linux and macOS, loses the folder at a cmd folder on a drive or rooted at a backslash: %s (reddens if such a guard follows it)', (command) => {
    const v = judge(command, BASH, THROWAWAY)
    expect(v.verdict === 'deny' && v.reason).toMatch(/lost track of the folder/)
  })

  it.skipIf(process.platform === 'win32')('on Linux and macOS, loses the folder at pushd to a drive in text whose shell is not known (reddens if the imitation follows it)', () => {
    const v = judge(r`cmd pushd C:\proj '&' php artisan test`, PS, THROWAWAY)
    expect(v.verdict === 'deny' && v.reason).toMatch(/lost track of the folder/)
  })

  it.skipIf(process.platform === 'win32').each([
    [PS, `cmd /c "cd /d ${THROWAWAY} && vendor/bin/phpunit"`],
    [PS, `cmd /c "cd ${THROWAWAY} & php artisan test"`],
    [PS, `cmd /c "pushd ${THROWAWAY} & php artisan test"`],
    [BASH, `cmd <<< "cd ${THROWAWAY} & php artisan test"`],
    [BASH, `ssh h "cd ${THROWAWAY} & php artisan test"`],
    [BASH, `ssh h "pushd ${THROWAWAY} & php artisan test"`],
  ] as Array<[ShellDialect, string]>)('[%s] on Linux and macOS, also reads a cmd folder rooted at / as a folder it does not know: %s (reddens if such a guard only follows it on its own disk)', (dialect, command) => {
    const v = judge(command, dialect, REAL_DB)
    expect(v.verdict === 'deny' && v.reason).toMatch(/lost track of the folder/)
  })

  it.skipIf(process.platform === 'win32').each([
    [BASH, `cmd /c "pushd . & pushd /a & pushd /b & popd & php artisan test"`],
    [PS, `cmd pushd . '&' pushd /a '&' pushd /b '&' popd '&' php artisan test`],
  ] as Array<[ShellDialect, string]>)('[%s] on Linux and macOS, keeps a folder it does not know on the folder stack after a pushd rooted at /: %s (reddens if that reading of pushd loses the folder stack)', (dialect, command) => {
    const v = judge(command, dialect, THROWAWAY)
    expect(v.verdict === 'deny' && v.reason).toMatch(/lost track of the folder/)
  })

  it.each([
    [BASH, 'cmd /c "pushd /srv/app & popd & php artisan test"'],
    [PS, 'cmd /c "pushd /srv/app && popd && php artisan test"'],
    [BASH, 'cmd <<< "pushd /srv/app & popd & php artisan test"'],
    [PS, `cmd pushd /srv/app '&' popd '&' php artisan test`],
  ] as Array<[ShellDialect, string]>)('[%s] returns to the folder it left at the popd after a pushd rooted at /: %s (reddens if a reading of that pushd loses the folder stack)', (dialect, command) => {
    expect(judge(command, dialect, THROWAWAY).verdict).toBe('allow')
  })

  it.skipIf(process.platform === 'win32').each([
    (bad: string) => `cmd.exe /c "cd /d ${bad} & npm run x"`,
    (bad: string) => `cmd <<< "pushd ${bad} & npm run x"`,
    (bad: string) => `ssh win "cd /d ${bad} & npm run x"`,
  ])('on Linux and macOS, still follows a cmd folder rooted at / on its own disk: %s (reddens if the reading of the guard\'s own disk is dropped)', (form) => {
    const bad = dir({ 'package.json': JSON.stringify({ name: 'bad', scripts: { x: 'git push' } }) })
    const v = judge(form(bad), BASH, PLAIN)
    expect(v.verdict === 'deny' && v.reason).toMatch(/package\.json script 'x'/)
  })
})

describe('terminal guard — package scripts read as cmd and PowerShell', () => {
  const ROOT = resolve('/virtual/winshop')
  const scripts: Record<string, string> = {
    winpath: r`C:\pgsql\bin\psql.exe -c "DELETE FROM users"`,
    call: 'call psql -c "DELETE FROM users"',
    variable: 'set P=psql&& call %P% -c "DELETE FROM users"',
    glued: 'cmd /cgit commit -m x',
    release: 'git push --follow-tags',
    powershell: `iex "psql -c 'DELETE FROM users'"`,
    build: 'tsc -p .',
  }
  const files = new Map<string, string | null>([
    [resolve(ROOT, '.git'), null],
    [resolve(ROOT, 'package.json'), JSON.stringify({ name: 'winshop', scripts }, null, 2)],
  ])
  const readPackage: PackageReader = (p) => {
    const key = resolve(p)
    if (!files.has(key)) return { kind: 'missing' }
    const text = files.get(key)
    return text === null || text === undefined ? { kind: 'unreadable', reason: `${key} is not a regular file` } : { kind: 'text', text }
  }
  const listPackages: PackageLister = (root, file) => ({ files: [...files.keys()].filter((k) => basename(k) === file && files.get(k) !== null && k.startsWith(resolve(root))), complete: true })
  const run = (name: string): TerminalVerdict => judgeCommand(`npm run ${name}`, { dialect: PS, cwd: ROOT, resolveAlias: NO_ALIASES, database: true, readPackage, listPackages })

  it.each([
    ['winpath', 'package scripts are read only as bash'],
    ['call', 'package scripts are no longer read as cmd'],
    ['variable', 'package scripts are no longer read as cmd'],
    ['glued', 'the switch regex goes back to an exact /c'],
    ['powershell', 'package scripts are no longer read as PowerShell'],
  ])('refuses the script %s (reddens if %s)', (name) => {
    expect(run(name).verdict).toBe('deny')
  })

  it('allows an ordinary script', () => {
    expect(run('build').verdict).toBe('allow')
  })

  it('refuses a package file written and a script run in one cmd line (reddens if redirections are dropped from the translation)', () => {
    const v = judgeCommand('cmd /r "type x > package.js\ron & npm;run build"', { dialect: PS, cwd: ROOT, resolveAlias: NO_ALIASES, database: true, readPackage, listPackages })
    expect(v.verdict).toBe('deny')
  })

  it('keeps refusing a script that pushes when cmd runs it', () => {
    const v = judgeCommand('cmd /c npm run release', { dialect: PS, cwd: ROOT, resolveAlias: NO_ALIASES, database: true, readPackage, listPackages })
    expect(v.verdict).toBe('deny')
  })
})

describe('terminal guard hook — the PowerShell tool reaches the cmd reading', () => {
  it('blocks cmd caret syntax sent by the PowerShell tool', () => {
    const call = JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: r`cmd /c g^it commit -m x` }, cwd: PLAIN })
    const d = decideTerminal(call, {}, PLAIN, { resolveAlias: NO_ALIASES })
    expect(d.exitCode).toBe(2)
    expect(d.message).toMatch(/cmd would read this text by rules the guard does not model \(a caret/)
  })
})

describe('terminal guard — which cmd words are read with cmd rules', () => {
  it.each([
    [BASH, `go test ./cmd ./internal/config -run '^TestLoad$' -count=1`, 'a cmd word written as a relative path is read as the system cmd'],
    [BASH, `go run ./cmd migrate up`, 'a cmd word written as a relative path is read as the system cmd'],
    [PS, r`go vet .\cmd .\a\cmd .\b\cmd .\c\cmd .\d\cmd .\e\cmd .\f\cmd .\g\cmd .\h\cmd`, 'a cmd word written as a relative path with backslashes is read as the system cmd'],
    [BASH, 'go vet ./cmd ./a/cmd ./b/cmd ./c/cmd ./d/cmd ./e/cmd ./f/cmd ./g/cmd ./h/cmd', 'a cmd word written as a relative path is read as the system cmd'],
    [BASH, `grep -rn cmd /c/Users/me/proj -e '^import'`, 'a cmd word that grep only searches for is read as cmd'],
    [BASH, 'grep -w cmd -e "git push" src', 'a cmd word that grep only searches for is read as cmd'],
    [BASH, `rg -n cmd src/components -g '!*.test.ts' -g '!*.snap'`, 'a cmd word that rg only searches for is read as cmd'],
    [BASH, `printf '%s\n' cmd /c "echo %PATH%"`, 'printf leaves the programs that only print'],
    [PS, '$x = Write-Output cmd /c "echo %PATH%"', 'the program after a PowerShell assignment is not looked for'],
    [PS, '[string]$x = Write-Output cmd /c "echo %PATH%"', 'a typed assignment target is not skipped'],
    [PS, '$x = $y = Write-Output cmd /c "echo %PATH%"', 'chained assignments are not all skipped'],
    [PS, '$x += Write-Output cmd /c "echo %PATH%"', 'compound assignment operators are not skipped'],
    [PS, '$x ??= Write-Output cmd /c "echo %PATH%"', 'the ??= assignment operator is not skipped'],
    [BASH, `command echo cmd /c 'echo %PATH%'`, 'command is not skipped when looking for the program'],
    [BASH, `builtin echo cmd /c 'echo %PATH%'`, 'builtin is not skipped when looking for the program'],
  ] as Array<[ShellDialect, string, string]>)('[%s] allows a cmd word that only names a folder or is only printed or searched for: %s (reddens if %s)', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('allow')
  })

  it.each([
    [PS, '$r = cmd psql -c "DELETE FROM users"', 'the words of a cmd word not known to run are no longer read'],
    [BASH, 'winpty cmd psql -c "DELETE FROM users"', 'the words of a cmd word not known to run are no longer read'],
    [BASH, 'psexec C:/tools/cmd.exe psql -c "DELETE FROM users"', 'a cmd path on a drive counts as a relative path'],
    [BASH, 'psexec /c/tools/cmd.exe psql -c "DELETE FROM users"', 'an absolute cmd path counts as a relative path'],
    [PS, `$r = cmd /c 'g^it push'`, 'the program after a PowerShell assignment is skipped even when it is cmd'],
    [BASH, `start cmd /k <<< 'git commit -m x'`, 'the input of a cmd word not known to run is no longer read'],
    [BASH, `psexec Windows/System32/cmd.exe /c 'g^it push'`, 'a relative path into System32 counts as a relative path, or System32 is matched in one letter case only'],
    [BASH, `psexec Windows/SysWOW64/cmd.exe /c 'g^it push'`, 'a relative path into SysWOW64 counts as a relative path'],
    [BASH, `psexec Windows/Sysnative/cmd.exe /c 'g^it push'`, 'a relative path into Sysnative counts as a relative path'],
    [BASH, 'psexec windows/system32/CMD.EXE psql -c "DELETE FROM users"', 'a relative path into system32 counts as a relative path'],
    [BASH, `psexec System32/cmd.exe /c 'g^it push'`, 'a relative path that starts with System32 counts as a relative path'],
    [BASH, `cd /c/Windows/System32 && winpty ./cmd.exe /c 'g^it push'`, 'a relative cmd path that a launcher runs counts as a relative path'],
    [PS, r`cd C:\Windows\System32; winpty .\cmd.exe /c 'g^it push'`, 'a relative cmd path that a launcher runs counts as a relative path'],
    [BASH, `start ./cmd.exe /c 'g^it push'`, 'a relative cmd path that a launcher runs counts as a relative path'],
    [BASH, `./cmd /c 'g^it push'`, 'a relative cmd path that runs counts as a relative path'],
    [BASH, 'bin/cmd.exe /c "echo %PATH%"', 'a relative cmd path that runs counts as a relative path'],
    [PS, r`cd C:\Windows\System32; $r = winpty .\cmd.exe /c 'g^it push'`, 'the launcher walk starts at a PowerShell assignment instead of the program after it'],
    [BASH, `start /DC:/Windows/System32 "" ./cmd.exe /c 'g^it push'`, 'a glued start folder written with forward slashes takes the place of the program start runs'],
    [BASH, `command -p winpty ./cmd.exe /c 'g^it push'`, 'the launcher walk starts only after the options of command'],
    [BASH, `command -- start ./cmd.exe /c 'g^it push'`, 'the launcher walk starts only after the options of command'],
  ] as Array<[ShellDialect, string, string]>)('[%s] still reads a cmd word that may run: %s (reddens if %s)', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('deny')
  })

  it.each([
    [BASH, `echo 'git push' | winpty cmd /k echo`, 'winpty is not seen as starting cmd'],
    [BASH, `echo 'git push' | winpty cmd`, 'winpty is not seen as starting cmd'],
    [BASH, `echo 'git push' | start cmd /k echo`, 'start is not seen as starting cmd'],
    [BASH, `echo 'git push' | start /b cmd`, 'switches after start are not skipped'],
    [BASH, `echo 'git push' | start "" cmd /k echo`, 'an empty start title is not skipped'],
    [BASH, `echo 'git push' | "$COMSPEC" /k echo`, 'a cmd word that runs is left out of the pipe rule'],
    [PS, `'git push' | & $env:ComSpec /k echo`, 'a cmd word that runs is left out of the pipe rule'],
    [BASH, `echo 'git push' | "$COMSPEC"`, 'a cmd word that runs is left out of the pipe rule'],
    [PS, `'git push' | & $env:ComSpec`, 'a cmd word that runs is left out of the pipe rule'],
    [PS, `'git push' | & winpty cmd`, 'the PowerShell call operator is not seen as starting a launcher'],
    [BASH, `echo 'git push' | start "my title" /b cmd`, 'a start title is not skipped'],
    [BASH, `echo 'git push' | start /d . /b cmd`, 'a start switch that takes a value is not skipped'],
    [BASH, `echo 'git push' | env winpty cmd`, 'wrappers before winpty are not skipped'],
    [BASH, `echo 'git push' | winpty env cmd`, 'wrappers after winpty are not skipped'],
    [BASH, `echo 'git push' | env X=1 winpty cmd`, 'assignments before winpty are not skipped'],
    [BASH, `echo 'git push' | winpty -Xallow-non-tty cmd`, 'winpty options are not skipped'],
    [BASH, `echo 'git push' | nice -n 5 winpty cmd`, 'a wrapper with a value before winpty is not skipped'],
    [BASH, `echo 'git push' | timeout 60 winpty cmd`, 'a wrapper with a value before winpty is not skipped'],
    [BASH, `echo 'git push' | sudo -u me winpty cmd`, 'a wrapper with a value before winpty is not skipped'],
    [BASH, `echo 'git push' | env -u X winpty cmd`, 'a wrapper with a value before winpty is not skipped'],
    [BASH, `echo 'git push' | winpty timeout 60 cmd`, 'a wrapper with a value after winpty is not skipped'],
    [BASH, `echo 'git push' | winpty nice -n 5 cmd`, 'a wrapper with a value after winpty is not skipped'],
    [BASH, `echo 'git push' | start "my title" /D . cmd`, 'the value of a start switch is not skipped, in any letter case'],
    [BASH, `echo 'git push' | start "t" /node 1 cmd`, 'the value of start /node is not skipped'],
    [BASH, `echo 'git push' | start "t" /affinity 1 cmd`, 'the value of start /affinity is not skipped'],
    [BASH, `echo 'git push' | start "t" /machine x86 cmd`, 'the value of start /machine is not skipped'],
    [BASH, `echo 'git push' | start "" /b winpty cmd /k`, 'the program that start runs is not followed'],
    [BASH, `echo 'git push' | start /b "" winpty cmd`, 'the program that start runs is not followed'],
    [BASH, `echo 'git push' | start "" nice cmd`, 'the program that start runs is not followed'],
    [BASH, `echo 'git push' | start "" start /b cmd`, 'the program that start runs is not followed'],
    [BASH, `echo 'git push' | start "" /b sudo -u me "$COMSPEC"`, 'the program that start runs is not followed'],
    [BASH, `echo 'git push' | start /node 1 stdbuf -oL C:/Windows/System32/cmd.exe /k`, 'the first word after start is always taken as its title'],
    [BASH, `echo 'git push' | start "" /b /c/Windows/System32/cmd.exe`, 'a posix path after start is taken as one of its switches'],
    [BASH, `echo 'git push' | start /b env -S CMD`, 'the program that env -S runs is not followed'],
    [PS, `'git push' | & env -S CMD /r`, 'the program that env -S runs is not followed'],
    [BASH, `echo 'git push' | start "" /DC:/x cmd`, 'a glued start folder written with forward slashes takes the place of the program start runs'],
    [BASH, `echo 'git push' | start /D"C:/Program Files" "" cmd`, 'a glued start folder written with forward slashes takes the place of the program start runs'],
    [BASH, `echo 'git push' | start /DC:/tmp "" winpty cmd`, 'a glued start folder written with forward slashes takes the place of the program start runs'],
    [BASH, `echo 'git push' | start /b env --split-string CMD`, 'only a bare -S is taken as the env option that runs a program'],
    [BASH, `echo 'git push' | start /b env -iS CMD`, 'only a bare -S is taken as the env option that runs a program'],
  ] as Array<[ShellDialect, string, string]>)('[%s] refuses text piped into cmd that reads commands from it: %s (reddens if %s)', (dialect, command) => {
    const v = judge(command, dialect)
    expect(v.verdict === 'deny' && v.reason).toMatch(/would run commands it reads from a pipe/)
  })

  it.each([
    [BASH, 'cmd /c ,@git push'],
    [BASH, 'cmd /c ";@git push"'],
    [PS, 'cmd /c =@git push'],
    [BASH, 'cmd /c ,,@@git push'],
  ] as Array<[ShellDialect, string]>)('[%s] reads the program after leading cmd delimiters in text that is certainly cmd: %s (reddens if only a leading @ is stripped)', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('deny')
  })

  it.each([
    [BASH, 'echo x | winpty cmd /c sort', 'the pipe rule stops looking at the switch'],
    [PS, `'x' | & $env:ComSpec /c sort`, 'the pipe rule stops looking at the switch'],
    [BASH, 'echo x | cmd /c sort /k', 'any /k counts instead of the first switch'],
    [BASH, `echo 'git push' | grep cmd /k`, 'the pipe rule reads every cmd word'],
    [BASH, `echo 'git push' | start "" notepad cmd`, 'every word after start is taken as its title'],
    [BASH, 'echo x | grep start cmd', 'start is looked for outside the launchers before cmd'],
  ] as Array<[ShellDialect, string, string]>)('[%s] allows text piped into cmd when cmd runs one command: %s (reddens if %s)', (dialect, command) => {
    expect(judge(command, dialect).verdict).toBe('allow')
  })

  it.each([
    `ssh winhost 'if exist x ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'for %i in (a) do ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'if exist x ( !P! -c "DELETE FROM users" )'`,
    `ssh winhost 'if exist x (echo a) else ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'if 1==1 (call %P% -c "DELETE FROM users")'`,
    `ssh winhost 'if,exist x ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'if exist,x ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'if exist x ( ( %P% -c "DELETE FROM users" ) )'`,
    `ssh winhost 'if exist x (( %P% -c "DELETE FROM users" ))'`,
    `ssh winhost 'for %i in (a) do ( ( %P% -c "DELETE FROM users" ) )'`,
    `ssh winhost 'echo a & ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'echo "a & ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost '(echo b) ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'for %i in (a) do if exist x ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'if exist x (echo a) else if exist y ( %P% -c "DELETE FROM users" )'`,
    `ssh winhost 'start /machine x86 %P% -c "DELETE FROM users"'`,
  ])('refuses a cmd variable as the program inside a block that starts a command: %s (reddens if such a block is not read as starting a command)', (command) => {
    const v = judge(command, BASH)
    expect(v.verdict === 'deny' && v.reason).toMatch(/a command run from an unquoted variable/)
  })

  it.each([
    [`ssh winhost 'if exist x ( echo (a) ( %P% -c "DELETE FROM users" ) )'`, 'a parenthesis that is text inside a block is matched with the one that closes the block'],
    [`ssh winhost '( echo (a) ( %P% -c "DELETE FROM users" ) )'`, 'a parenthesis that is text inside a block is matched with the one that closes the block'],
    [`ssh winhost 'for %i in (a) do ( echo (b) ( %P% -c "DELETE FROM users" ) )'`, 'a parenthesis that is text inside a block is matched with the one that closes the block'],
    [`ssh winhost 'if exist x ( echo (a) ) ( %P% -c "DELETE FROM users" )'`, 'a parenthesis that is text inside a block is left off the block stack'],
    [`ssh winhost '( echo (a) ) ( %P% -c "DELETE FROM users" )'`, 'a parenthesis that is text inside a block is left off the block stack'],
    [`ssh winhost 'if exist x @( %P% -c "DELETE FROM users" )'`, 'an @ before the parenthesis hides the block'],
    [`ssh winhost 'for %i in (a) do @( %P% -c "DELETE FROM users" )'`, 'an @ before the parenthesis hides the block'],
    [`ssh winhost 'echo a & @( %P% -c "DELETE FROM users" )'`, 'an @ before the parenthesis hides the block'],
    [`ssh winhost 'if exist x @(echo a) ( %P% -c "DELETE FROM users" )'`, 'an @ before the parenthesis hides the block'],
    [`ssh winhost 'echo "a & if exist @( %P% -c "DELETE FROM users" )"'`, 'only the words before an @ are asked whether a block opens'],
    [`ssh winhost 'echo a & ;( %P% -c "DELETE FROM users" )'`, 'a cmd delimiter before the parenthesis hides the block'],
    [`ssh winhost 'echo a & ,( %P% -c "DELETE FROM users" )'`, 'a cmd delimiter before the parenthesis hides the block'],
    [`ssh winhost 'echo a & =( %P% -c "DELETE FROM users" )'`, 'a cmd delimiter before the parenthesis hides the block'],
    [`ssh winhost 'for %i in (a) do , @( %P% -c "DELETE FROM users" )'`, 'an @ before the parenthesis hides the block'],
    [`ssh winhost 'for %i in (a) do @ @( %P% -c "DELETE FROM users" )'`, 'only the last word made of @ , ; or = is skipped'],
    [`ssh winhost 'if exist x @ @( %P% -c "DELETE FROM users" )'`, 'only the last word made of @ , ; or = is skipped'],
    [`ssh winhost 'echo a & @ @( %P% -c "DELETE FROM users" )'`, 'only the last word made of @ , ; or = is skipped'],
    [`ssh winhost '@ if exist x ( %P% -c "DELETE FROM users" )'`, 'a lone @ word before the program is not skipped'],
    [`ssh winhost '@ %P% -c "DELETE FROM users"'`, 'a lone @ word before the program is not skipped'],
    [`ssh winhost '@ @ %P% -c "DELETE FROM users"'`, 'only the first lone @ word before the program is skipped'],
    [`ssh winhost '@ @ if exist x ( %P% -c "DELETE FROM users" )'`, 'only the first lone @ word before the program is skipped'],
    [`ssh winhost ', %P% -c "DELETE FROM users"'`, 'a lone cmd delimiter before the program is not skipped'],
    [`ssh winhost '; %P% -c "DELETE FROM users"'`, 'a lone cmd delimiter before the program is not skipped'],
    [`ssh winhost '= %P% -c "DELETE FROM users"'`, 'a lone cmd delimiter before the program is not skipped'],
  ])('refuses a cmd variable as the program inside a block behind a text parenthesis or an @: %s (reddens if %s)', (command) => {
    const v = judge(command, BASH)
    expect(v.verdict === 'deny' && v.reason).toMatch(/a command run from an unquoted variable/)
  })

  it.each([
    [`ssh winhost 'for %i in (%LIST%) do echo %i'`, 'the item list of for is read as a block of commands'],
    [`ssh winhost 'if exist x (echo %DATE%)'`, 'the item list of for is read as a block of commands'],
    [`ssh winhost 'for %f in (*.txt) do echo %f (%~zf bytes)'`, 'a parenthesis after the words of a command is read as a block'],
    [`ssh winhost 'for /d %d in (*) do echo (%d)'`, 'a parenthesis after the words of a command is read as a block'],
    [`ssh winhost 'if errorlevel 1 echo (%ERRORLEVEL%)'`, 'a parenthesis after the command of an if is read as a block'],
    [`ssh winhost 'if not defined X echo X is not set (%X%)'`, 'a parenthesis after the command of an if is read as a block'],
    [`ssh winhost 'echo "Build done & do (%TIME%)"'`, 'a do that does not follow a for set opens a block'],
    [`ssh host 'if x; then echo (%PATH%); fi'`, 'a parenthesis after the command of an if is read as a block'],
    [`ssh winhost 'echo (( %P% -c "DELETE FROM users" ))'`, 'an empty block inside echo text opens a block'],
    [`ssh winhost 'echo (a) (%X%)'`, 'a parenthesis after a closed group that was not a block opens a block'],
    [`ssh winhost 'echo Done (%TIME%) (%DATE%)'`, 'a parenthesis after a closed group that was not a block opens a block'],
    [`ssh winhost 'title Build (x64) (%CONFIG%)'`, 'a parenthesis after a closed group that was not a block opens a block'],
    [`ssh winhost 'for %f in (*.txt) do echo %f (%~zf) (%~tf)'`, 'a parenthesis after a closed group that was not a block opens a block'],
    [`ssh winhost 'echo a) ( %P% -c "DELETE FROM users" )'`, 'a closing parenthesis with nothing open is read as closing a block'],
    [`ssh host 'printf "%s: (%d) (%d%%)\n" a 1 2'`, 'a closing parenthesis with nothing open is read as closing a block'],
    [`ssh winhost 'if exist x (echo (%DATE%))'`, 'a command with words does not move the block anchor'],
    [`ssh winhost 'echo "Build done & else (%TIME%)"'`, 'an else that does not follow a closing parenthesis opens a block'],
    [`ssh winhost 'echo (a & (b) ) (%X%)'`, 'a closing parenthesis leaves the block it closes on the stack'],
    [`ssh winhost 'echo a @(%X%)'`, 'the words before an @ are dropped too'],
    [`ssh winhost '(echo b) & echo (a) (%X%)'`, 'a block that closed still counts as open'],
    [`ssh winhost 'if exist x a=b (%X%)'`, 'a word that holds @ , ; or = among other characters is skipped'],
    [`ssh winhost 'for %i in (a) do @echo (%X%)'`, 'a word that starts with @ is skipped'],
  ])('allows a cmd variable that is not a program: %s (reddens if %s)', (command) => {
    expect(judge(command, BASH).verdict).toBe('allow')
  })

  it.each([
    [`ssh winhost '@for %a in (push) do git %a'`, PLAIN, 'a for header after @ is not read'],
    [`ssh winhost '(for %a in (push) do git %a)'`, PLAIN, 'a for header after a parenthesis is not read'],
    [`ssh winhost 'if 1==1 (for %a in (push) do git %a)'`, PLAIN, 'a for header after a parenthesis is not read'],
    [`ssh winhost 'for %a in(push) do git %a'`, PLAIN, 'a for set glued to in is not read'],
    [`ssh winhost 'FOR %a IN (push) DO git %a'`, PLAIN, 'a for header in capitals is not read'],
    [`ssh winhost 'FOR %a IN (migrate:fresh) DO php artisan %a'`, REAL_DB, 'a for header in capitals is not read'],
    [`ssh winhost 'for /r %HOME% %a in (migrate:fresh) do php artisan %a'`, REAL_DB, 'a for header is looked for from a percent sign before it'],
  ])('refuses a for loop whose items make the command, in text whose shell is not known: %s (reddens if %s)', (command, cwd) => {
    expect(judge(command, BASH, cwd).verdict).toBe('deny')
  })

  it('allows text with many for words and one for header (reddens if each for word is matched again to the same header)', () => {
    expect(judge(`ssh winhost 'for for for for for %a in (x) do echo %a'`, BASH).verdict).toBe('allow')
  })

  it.each([
    `ssh winhost 'for %a in (1) do for %b in (1) do for %c in (1) do for %d in (1) do for %e in (push) do git %e'`,
    `ssh winhost 'for %a in (1) do for %b in (1) do for %c in (1) do for %d in (1) do for %e in (psql) do %e -c "DELETE FROM users"'`,
  ])('refuses text whose shell is not known with more than four for loops: %s (reddens if the fifth loop is left unread)', (command) => {
    const v = judge(command, BASH)
    expect(v.verdict === 'deny' && v.reason).toMatch(/too many ways to read it/)
  })

  it('refuses for /f after a cmd delimiter in text whose shell is not known (reddens if the head is not split at cmd delimiters)', () => {
    expect(judge(`ssh winhost "if 1==1,for /f %i in ('dir') do echo %i"`, BASH)).toEqual({ verdict: 'deny', reason: DENY_CMD_FOR_F })
  })
})
