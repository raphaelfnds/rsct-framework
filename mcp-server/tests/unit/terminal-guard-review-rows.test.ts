import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { judgeCommand, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const BOM = '\uFEFF'
const BOUND_MS = 1500
const HEAVY_MS = 4000

const roots: string[] = []
afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true })
})

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-review-rows-'))
  roots.push(dir)
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), content)
  }
  return dir
}

const pkg = (name: string, scripts: Record<string, string>): string => JSON.stringify({ name, scripts })
const PHPUNIT_MYSQL = '<?xml version="1.0"?>\n<phpunit>\n  <php>\n    <env name="DB_CONNECTION" value="mysql"/>\n  </php>\n</phpunit>\n'
const PHPUNIT_MEMORY =
  '<?xml version="1.0"?>\n<phpunit bootstrap="vendor/autoload.php">\n  <php>\n    <env name="APP_ENV" value="testing"/>\n' +
  '    <env name="DB_CONNECTION" value="sqlite" force="true"/>\n    <env name="DB_DATABASE" value=":memory:" force="true"/>\n  </php>\n</phpunit>\n'

function laravelSafe(extra: Record<string, string> = {}): Record<string, string> {
  return {
    artisan: '#!/usr/bin/env php\n',
    'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
    '.env': 'APP_NAME=app\nDB_CONNECTION=mysql\nDB_DATABASE=app\n',
    '.env.testing': 'DB_CONNECTION=mysql\nDB_DATABASE=app_testing\n',
    '.env.staging': 'DB_URL=mysql://root@prod/app\n',
    'package.json': pkg('app', { t: 'php artisan test', push: 'git push' }),
    'phpunit.xml': PHPUNIT_MEMORY,
    'tests/Feature/ExampleTest.php': '<?php\n',
    'vendor/autoload.php': '<?php\n',
    'vendor/bin/phpunit': '#!/usr/bin/env php\n',
    ...extra,
  }
}

const FX = {
  plain: () => tree({ 'package.json': pkg('plain', { build: 'tsc' }) }),
  shop: () =>
    tree({
      'package.json': pkg('shop', { build: 'tsc -p .', t: 'git push', x: 'git push' }),
      'bad/package.json': pkg('bad', { x: 'git push', build: 'tsc -p .' }),
      'sub/package.json': pkg('sub', { y: 'git push' }),
    }),
  s2: () => tree({ 'package.json': pkg('s2', { build: 'tsc -p .', x: 'echo ok' }), 'bad/package.json': pkg('bad', { x: 'git push', build: 'tsc -p .' }) }),
  lar: () =>
    tree({
      artisan: '#!/usr/bin/env php\n',
      'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
      'phpunit.xml': PHPUNIT_MYSQL,
      'vendor/bin/phpunit': '#!/usr/bin/env php\n',
    }),
  safe: () => tree({ 'package.json': pkg('safe', { x: 'echo hi', test: 'echo hi', db: 'echo db', build: 'echo b' }) }),
  seed: () => tree({ 'package.json': pkg('seed', { seed: 'cat wipe.sql | psql app', load: 'psql app < wipe.sql', db: 'psql app' }) }),
  mono: () =>
    tree({
      'package.json': pkg('mono', { x: 'echo hi', test: 'echo hi' }),
      'packages/a/package.json': pkg('a', { x: 'git push', test: 'echo a' }),
      'packages/b/package.json': pkg('b', { x: 'echo b', test: 'echo b' }),
    }),
  bad: () =>
    tree({
      'package.json': pkg('bad', { x: 'git push', test: 'git push', tidy: 'echo ok', db: 'psql app', reset: 'psql -c "DELETE FROM users"', build: 'tsc -p .' }),
    }),
  L: () => tree(laravelSafe()),
  P: () => tree({ 'package.json': pkg('p', { push: 'git push', deploy: 'git push origin main', build: 'tsc', lint: 'eslint .' }) }),
  LBOM: () =>
    tree(
      laravelSafe({
        '.env.ci': `${BOM}APP_CONFIG_CACHE=/tmp/c.php\r\n`,
        '.env.prod1': `${BOM}DB_DATABASE=prod\r\n`,
        '.env.testing': `${BOM}DB_URL=mysql://root@prod/app\r\nDB_CONNECTION=mysql\r\n`,
      }),
    ),
  LBOMENV: () => tree(laravelSafe({ '.env.prod1': `${BOM}DB_DATABASE=prod\r\n`, '.env.ci1': `${BOM}DB_DATABASE=app_ci_testing\r\n` })),
  LCRLF: () => tree(laravelSafe({ '.env.ci': 'APP_CONFIG_CACHE=/tmp/c.php\r\n', '.env.prod': 'DB_DATABASE=prod\r\nDB_CONNECTION=mysql\r\n' })),
  redos: () => tree({ 'package.json': pkg('r', { aaaaaaaaaaaaaaaaaaaaaaaaaa: 'echo hi', x: 'git push' }) }),
  pipesub: () => tree({ 'package.json': pkg('root', { build: 'tsc' }), 'sub/package.json': pkg('sub', { db: 'psql app', build: 'tsc' }) }),
  pi: () => tree({ 'package.json': pkg('pi', { postinstall: 'prisma migrate deploy', build: 'tsc' }) }),
  hooks: () => tree({ 'package.json': pkg('hooks', { prepare: 'git config core.hooksPath .githooks', build: 'tsc' }) }),
  gi: () => tree({ 'package.json': pkg('gi', { i: 'git init' }) }),
  Ls1: () => tree(laravelSafe({ 'package.json': pkg('app', { t: 'php artisan test', s1: 'Set-Item env:DB_CONNECTION mysql ; foo npx -c phpunit' }) })),
}
type Fixture = keyof typeof FX
const made = new Map<Fixture, string>()
const folder = (f: Fixture): string => made.get(f) ?? (made.set(f, FX[f]()), made.get(f)!)

type Row = [dialect: 'b' | 'p', fixture: Fixture, command: string, verdict: 'allow' | 'deny', database?: false]
const DIALECT: Record<Row[0], ShellDialect> = { b: 'bash', p: 'powershell' }
const judge = (d: Row[0], f: Fixture, command: string, database = true) =>
  judgeCommand(command, { dialect: DIALECT[d], cwd: folder(f), resolveAlias: NO_ALIASES, database })

function rows(title: string, list: Row[]): void {
  describe(title, () => {
    it.each(list.map((r) => [`${r[3]} ${r[0] === 'p' ? 'powershell' : 'bash'} ${r[1]}${r[4] === false ? ' (no database rule)' : ''}: ${r[2]}`, r] as const))('%s', (_name, r) => {
      expect(judge(r[0], r[1], r[2], r[4] !== false).verdict).toBe(r[3])
    })
  })
}

rows('a heredoc carried into a command hands its body on only when the inner command has no input of its own', [
  ['b', 'safe', "bash -c 'cat wipe.sql | psql app' <<'EOF'\nSELECT 1;\nEOF", 'deny'],
  ['b', 'safe', "bash -c 'psql app < wipe.sql' <<< ''", 'deny'],
  ['b', 'safe', "eval 'psql app < wipe.sql' <<'EOF'\nSELECT 1;\nEOF", 'deny'],
  ['b', 'safe', `cmd /c "psql app < wipe.sql" <<'EOF'\nSELECT 1;\nEOF`, 'deny'],
  ['b', 'safe', "bash -c 'cat wipe.sql | sqlite3 app.db' <<'EOF'\nSELECT 1;\nEOF", 'deny'],
  ['b', 'seed', "npm run seed <<< ''", 'deny'],
  ['b', 'seed', "npm run load <<EOF\nEOF", 'deny'],
  ['b', 'seed', 'npm run db; cat wipe.sql | npm run db', 'deny'],
  ['b', 'seed', 'npm run db && npm run db < wipe.sql', 'deny'],
  ['b', 'seed', 'npm run db', 'allow'],
  ['b', 'safe', "ssh prod psql app <<'SQL'\nSELECT 1;\nSQL", 'allow'],
  ['b', 'safe', "ssh prod psql app <<'SQL'\nDELETE FROM users;\nSQL", 'deny'],
  ['b', 'safe', "bash -c 'psql app <<X\nSELECT 1\nX' <<'EOF'\nDELETE FROM t;\nEOF", 'allow'],
  ['b', 'safe', "bash -c 'psql app | cat' <<'EOF'\nDELETE FROM t;\nEOF", 'deny'],
])

rows('a pipe into a subshell reaches every command in it, in the folder the subshell reaches, and the substitutions of a piped command', [
  ['b', 'pipesub', 'cat wipe.sql | (cd sub && npm run db)', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | (cd sub; npm run db)', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | ( (cd sub && npm run db) )', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | (echo a; (cd sub && npm run db))', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | (echo a && (cd sub && npm run db))', 'deny'],
  ['b', 'pipesub', 'cat x | (npm run build); npm pkg set version=1.0.1', 'allow'],
  ['b', 'pipesub', "cat x | (npm run build); echo '{}' > package.json", 'allow'],
  ['b', 'pipesub', 'cat wipe.sql | (cd sub && out=$(npm run db))', 'deny'],
  ['b', 'pipesub', 'cd sub && echo hi > >(npm run db)', 'deny'],
  ['b', 'safe', 'cat dump.sql | (cd infra && docker compose exec -T db psql app)', 'deny'],
  ['b', 'safe', 'cat wipe.sql | out=$(psql app)', 'deny'],
  ['b', 'safe', 'cat wipe.sql | echo "$(psql app)"', 'deny'],
  ['b', 'safe', 'cat wipe.sql | (out=$(psql app))', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | (cd sub && npm run db)', 'allow', false],
  ['b', 'pipesub', '(cd sub && npm run db)', 'allow'],
  ['b', 'pipesub', '(cd sub && npm run db) | tee log', 'allow'],
  ['b', 'pipesub', 'cat wipe.sql | (cd sub && npm run build)', 'allow'],
  ['b', 'pipesub', 'echo x | (cd sub) && npm run db', 'allow'],
  ['b', 'safe', 'tar c . | (cd /dst && tar x)', 'allow'],
  ['b', 'safe', 'echo "$(psql app)" < wipe.sql', 'allow'],
  ['b', 'safe', 'git log | grep "$(git rev-parse HEAD)"', 'allow'],
  ['b', 'safe', 'ls | grep "$(date +%F)"', 'allow'],
])

rows('a php run reads its script under every flag reading, so a value option cannot hide artisan', [
  ['b', 'L', 'php --define artisan migrate:fresh', 'deny'],
  ['b', 'L', 'php --php-ini artisan db:wipe', 'deny'],
  ['b', 'L', 'php --zend-extension artisan migrate:fresh', 'deny'],
  ['b', 'L', 'php --define auto_prepend_file=/tmp/x.php artisan test', 'deny'],
  ['b', 'L', 'php --define memory_limit=1G artisan test', 'allow'],
  ['b', 'L', 'php --define memory_limit=1G artisan migrate:fresh', 'deny'],
  ['b', 'L', 'php -d memory_limit=1G artisan test', 'allow'],
  ['b', 'L', 'php -n artisan migrate:fresh', 'deny'],
  ['b', 'L', 'php -n -d auto_prepend_file=/tmp/x.php artisan test', 'deny'],
  ['b', 'L', 'php -n artisan test', 'allow'],
  ['b', 'L', 'php -l artisan', 'allow'],
  ['b', 'L', 'php -d opcache.enable_cli=1 -d opcache.preload=/tmp/x.php vendor/bin/phpunit', 'deny'],
  ['b', 'L', 'php -d opcache.enable_cli=1 vendor/bin/phpunit', 'allow'],
  ['b', 'P', 'php --define composer run push', 'allow'],
])

rows('a PowerShell call operator after an assignment, return, a hashtable key or foreach still runs a command', [
  ['p', 'plain', "$out = & $psql -c 'DELETE FROM users'", 'deny'],
  ['p', 'plain', "$psql = 'C:\\pg\\psql.exe'; $result = & $psql -U postgres -d app -c 'DELETE FROM sessions' 2>&1", 'deny'],
  ['p', 'plain', "return & $exe -c 'x'", 'deny'],
  ['p', 'plain', "@{ a = & $exe -c 'x' }", 'deny'],
  ['p', 'plain', "foreach ($l in & $exe -c 'x') {}", 'deny'],
  ['p', 'shop', '$r = & $npm run x', 'deny'],
  ['p', 'lar', '$r = & $php artisan test', 'deny'],
  ['p', 'plain', '$r = & $exe --version', 'allow'],
  ['p', 'plain', "$r = & $exe -c 'x'", 'allow', false],
  ['p', 'shop', '$r = & npm run build', 'allow'],
  ['p', 'plain', 'npm run build &', 'allow'],
  ['p', 'plain', '$x = 1; $y = $x', 'allow'],
])

rows('a PowerShell program taken from a member or an index of a variable is a program from a variable', [
  ['p', 'plain', 'Get-ChildItem *.ps1 | ForEach-Object { & $_.FullName }', 'deny'],
  ['p', 'plain', "& $tools.psql -c 'DELETE FROM users'", 'deny'],
  ['p', 'plain', "& $tools['psql'] -c 'DELETE FROM users'", 'deny'],
  ['p', 'plain', '& $tools.psql --version', 'allow'],
  ['p', 'plain', 'Get-ChildItem *.ps1 | ForEach-Object { & $_.FullName }', 'allow', false],
  ['p', 'plain', 'Copy-Item $src.FullName $dst', 'allow'],
  ['p', 'plain', '$x.Name = \'a\'', 'allow'],
  ['b', 'plain', 'cp "$SRC".bak x', 'allow'],
  ['b', 'plain', "''\"$1\" -c 'DELETE FROM t'", 'deny'],
  ['b', 'plain', "''\"$P\" -c 'DELETE FROM t'", 'deny'],
  ['b', 'safe', "''\"$1\" push", 'deny'],
  ['b', 'plain', "''\"$1\" -c 'DELETE FROM t'", 'allow', false],
  ['b', 'plain', 'echo "$1"', 'allow'],
])

rows('Start-Process with a program from a variable is judged like the call it makes', [
  ['p', 'plain', "Start-Process $exe -ArgumentList '-c','DELETE FROM users' -Wait", 'deny'],
  ['p', 'plain', "Start-Process -FilePath $exe -ArgumentList '-c','DELETE FROM users'", 'deny'],
  ['p', 'plain', "Start-Process $exe -ArgumentList '--version'", 'allow'],
  ['p', 'plain', 'Start-Process -FilePath $exe -Wait', 'allow', false],
  ['p', 'plain', 'Start-Process notepad $file', 'allow'],
])

rows('a command reached after a cd the guard cannot follow is judged in every folder from the start folder', [
  ['b', 'mono', 'cd "$d" && out=$(npm run x)', 'deny'],
  ['b', 'mono', 'for d in packages/*; do (cd "$d" && echo "$(npm run x)"); done', 'deny'],
  ['b', 'mono', "cd \"$d\" && sh -c 'npm run x'", 'deny'],
  ['b', 'mono', "cd \"$d\" && eval 'npm run x'", 'deny'],
  ['b', 'mono', 'cd "$d" && cmd /c npm run x', 'deny'],
  ['b', 'mono', "cd $d; pwsh -c 'npm run x'", 'deny'],
  ['p', 'mono', 'Set-Location $d; $o = $(npm run x)', 'deny'],
  ['b', 'safe', 'cd "$d" && out=$(npm run x)', 'allow'],
  ['b', 'mono', 'cd "$d" && out=$(npm run test)', 'allow'],
])

rows('environment written on the line before a Laravel run is read through wrappers, keywords and exports from a file', [
  ['b', 'L', 'export $(cat .env | xargs) && php artisan test', 'deny'],
  ['b', 'L', "export $(grep -v '^#' .env | xargs) && php artisan test", 'deny'],
  ['b', 'L', 'export `cat .env` && php artisan test', 'deny'],
  ['b', 'L', 'declare -x $(cat .env) && php artisan test', 'deny'],
  ['b', 'L', 'while read -r line; do export "$line"; done < .env; php artisan test', 'deny'],
  ['b', 'L', 'export "${K}"=prod; php artisan test', 'deny'],
  ['b', 'L', 'declare -x "$K"=prod; php artisan test', 'deny'],
  ['b', 'L', 'if [ -f .env ]; then source .env; fi; php artisan test', 'deny'],
  ['b', 'L', 'if true; then export DB_DATABASE=prod; fi; php artisan test', 'deny'],
  ['b', 'L', 'for x in 1; do DB_DATABASE=prod php artisan test; done', 'deny'],
  ['b', 'L', 'if true; then set -a; fi; php artisan test', 'deny'],
  ['b', 'L', '! source .env; php artisan test', 'deny'],
  ['b', 'L', 'time DB_DATABASE=prod php artisan test', 'deny'],
  ['b', 'L', 'timeout 600 env DB_DATABASE=prod php artisan test', 'deny'],
  ['b', 'L', 'sudo DB_DATABASE=prod php artisan test', 'deny'],
  ['b', 'L', 'builtin source .env.prod; php artisan test', 'deny'],
  ['b', 'L', 'shopt -o -s allexport; php artisan test', 'deny'],
  ['b', 'P', 'export $(cat .env | xargs) && npm run push', 'deny'],
  ['b', 'L', 'php artisan test', 'allow'],
  ['b', 'L', 'export PATH="$PATH:/x"; php artisan test', 'allow'],
  ['b', 'L', 'export APP_DEBUG=true; php artisan test', 'allow'],
  ['b', 'L', 'if [ -d vendor ]; then php artisan test; fi', 'allow'],
  ['b', 'L', 'time php artisan test', 'allow'],
  ['b', 'L', 'export NODE_OPTIONS="--max-old-space-size=$MEM"; php artisan test', 'allow'],
])

rows('an env file that starts with a UTF-8 byte order mark is read from its first key', [
  ['b', 'LBOM', 'php artisan test', 'deny'],
  ['b', 'LBOM', 'APP_ENV=ci php artisan test', 'deny'],
  ['b', 'LBOM', 'php artisan test --env=prod1', 'deny'],
  ['b', 'LCRLF', 'php artisan test', 'allow'],
  ['b', 'L', 'php artisan test', 'allow'],
  ['b', 'LBOMENV', 'php artisan test --env=prod1', 'deny'],
  ['b', 'LBOMENV', 'php artisan test', 'allow'],
])

describe('ADR-038 reads a .env.testing that starts with a byte order mark itself, before the newer reading', () => {
  it('names DB_URL in .env or .env.testing', () => {
    const v = judge('b', 'LBOM', 'php artisan test')
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/DB_URL or DATABASE_URL is set in \.env or \.env\.testing/)
  })
})

rows('parallel reading its commands from a file is refused like parallel reading them from input', [
  ['b', 'safe', 'parallel -a cmds.txt', 'deny'],
  ['b', 'safe', 'parallel --arg-file cmds.txt', 'deny'],
  ['b', 'safe', 'parallel -j4 -a cmds.txt', 'deny'],
  ['b', 'safe', 'parallel --arg-file=cmds.txt', 'deny'],
  ['b', 'safe', 'parallel -acmds.txt', 'deny'],
  ['b', 'safe', 'parallel -a urls.txt curl -O', 'allow'],
  ['b', 'safe', 'parallel gzip ::: a b c', 'allow'],
])

rows('a PowerShell command that writes a package file later on the line does not change how an earlier run is read', [
  ['p', 'shop', 'npm run build; $v = node --version; npm pkg set version=1.0.1', 'allow'],
  ['p', 'shop', 'npm run build; $v = node --version; npm pkg set version=1.0.1', 'allow', false],
  ['p', 'shop', "npm run build; $j = Get-Content package.json -Raw | ConvertFrom-Json; $j.version = '2.0.0'; $j | ConvertTo-Json | Set-Content package.json", 'allow'],
  ['p', 'shop', "npm pkg set scripts.build='git push'; $v = node --version; npm run build", 'deny'],
  ['p', 'shop', "Set-Content package.json '{}'; $o = npm run build", 'deny'],
  ['p', 'shop', "npm run build; Set-Content package.json '{}'", 'allow'],
])

rows('a quoted option value of a wrapper is not read as the program it runs', [
  ['b', 'plain', "find . -name '*.png' -print0 | xargs -0 -P \"$(nproc)\" -n 1 optipng", 'allow'],
  ['b', 'plain', "sudo -u \"$SUDO_USER\" -H bash -lc 'nvm use'", 'allow'],
  ['b', 'plain', 'env -C "$REPO" git status', 'allow'],
  ['b', 'shop', 'time -o "$LOG" npm test', 'allow'],
  ['b', 'plain', 'nice -n "${NICE:-10}" make', 'allow'],
  ['b', 'plain', 'doas -u "$U" make', 'allow'],
  ['b', 'plain', "sudo -u postgres \"$PSQL\" -c 'DELETE FROM t'", 'deny'],
  ['b', 'plain', "nice -n 5 \"$PSQL\" -c 'DELETE FROM t'", 'deny'],
  ['b', 'plain', "xargs -P 4 \"$PSQL\" -c 'DELETE FROM t'", 'deny'],
])

rows('a variable glued to an option of a database tool is an option value, not a command word', [
  ['b', 'plain', 'npx prisma migrate status --schema="$SCHEMA"', 'allow'],
  ['b', 'plain', 'npx prisma studio --port="$PORT"', 'allow'],
  ['b', 'plain', 'docker compose exec db mysqladmin ping -h localhost -u root --password="$MYSQL_ROOT_PASSWORD"', 'allow'],
  ['b', 'plain', 'python manage.py --settings="$S" showmigrations', 'allow'],
  ['b', 'plain', 'knex migrate:status --env="$NODE_ENV"', 'allow'],
  ['p', 'plain', 'npx prisma migrate status --schema=$schema', 'allow'],
  ['b', 'plain', 'rake assets:precompile RAILS_ENV="$RAILS_ENV"', 'allow'],
  ['b', 'plain', 'npx prisma migrate "$X"', 'deny'],
  ['b', 'plain', 'npx prisma "$X" reset', 'deny'],
  ['b', 'plain', 'npx prisma -"$X" migrate reset', 'deny'],
  ['b', 'plain', 'rake "$TASK"', 'deny'],
  ['b', 'plain', 'rake db:drop "$T"', 'deny'],
])

rows('a quoted PowerShell string after an assignment, return, throw or a hashtable key is a value, not a command', [
  ['p', 'lar', "$runner = 'phpunit'", 'allow'],
  ['p', 'lar', "$phpunit = './vendor/bin/phpunit'", 'allow'],
  ['p', 'lar', '$runner = "phpunit"', 'allow'],
  ['p', 'lar', "$cfg = @{ Runner = 'phpunit' }", 'allow'],
  ['p', 'lar', "return 'phpunit'", 'allow'],
  ['p', 'lar', "throw 'phpunit failed'", 'allow'],
  ['p', 'shop', "return 'npm run x'", 'allow'],
  ['p', 'lar', '$out = php artisan test', 'deny'],
  ['p', 'lar', '$o = ./vendor/bin/phpunit', 'deny'],
  ['p', 'lar', 'return phpunit', 'deny'],
  ['p', 'lar', 'throw phpunit', 'deny'],
  ['p', 'lar', '$cfg = @{ Runner = phpunit }', 'deny'],
  ['p', 'lar', "'phpunit'", 'deny'],
  ['p', 'shop', 'return npm run x', 'deny'],
  ['p', 'shop', 'exit npm run x', 'deny'],
  ['p', 'shop', '@{a = npm run x}', 'deny'],
])

rows('the version given to nvm exec and the user given to runuser are not read as the program', [
  ['b', 'safe', 'nvm exec $NODE_VERSION npm test', 'allow', false],
  ['b', 'safe', 'nvm exec ${NODE_VERSION:-20} npm run build', 'allow', false],
  ['b', 'safe', 'nvm exec "$NODE_VERSION" npm test', 'allow'],
  ['b', 'safe', 'nvm exec "$(cat .nvmrc)" npm test', 'allow'],
  ['b', 'safe', 'runuser -l $APP_USER -c \'npm test\'', 'allow', false],
  ['b', 'safe', 'runuser -l "$APP_USER" -c \'npm test\'', 'allow'],
  ['b', 'bad', 'nvm exec "$V" npm run x', 'deny'],
  ['b', 'bad', 'nvm exec 20 npm run x', 'deny'],
  ['b', 'bad', 'nvm exec npm run x', 'deny'],
  ['b', 'bad', 'runuser -l "$U" -c \'npm run x\'', 'deny'],
  ['b', 'bad', 'runuser -u app -- npm run x', 'deny'],
  ['b', 'bad', "runuser app -c 'npm run x'", 'deny'],
  ['b', 'safe', "nvm exec 20 \"$PSQL\" -c 'DELETE FROM t'", 'deny'],
  ['b', 'safe', "nvm exec \"$V\" \"$PSQL\" -c 'DELETE FROM t'", 'deny'],
])

rows('sqlite3 named among other words reads SQL only when a later word can be SQL', [
  ['b', 'safe', 'brew install sqlite3 redis mysql', 'allow'],
  ['b', 'safe', 'sudo apt-get install -y build-essential sqlite3 libsqlite3-dev python3-dev', 'allow'],
  ['b', 'safe', 'apt install -y php8.2 php8.2-sqlite3 sqlite3 php8.2-mysql composer', 'allow'],
  ['b', 'safe', 'pip install sqlite-utils sqlite3 pandas numpy', 'allow'],
  ['p', 'safe', 'choco install sqlite mysql postgresql -y', 'allow'],
  ['b', 'safe', 'ls node_modules/sqlite3 node_modules/pg node_modules/mysql2', 'allow'],
  ['b', 'safe', 'tar czf backup.tgz db/sqlite3 db/uploads db/logs', 'allow'],
  ['b', 'safe', 'docker run --rm -it -v $PWD:/data keinos/sqlite3 sqlite3 /data/app.db', 'allow'],
  ['b', 'safe', 'xyz sqlite3 app.db .tables', 'allow'],
  ['b', 'safe', 'xyz sqlite3 -init setup.sql app.db', 'deny'],
  ['b', 'safe', "xyz sqlite3 app.db 'DELETE FROM t'", 'deny'],
  ['b', 'safe', 'xyz sqlite3 app.db DELETE/**/FROM/**/t', 'deny'],
  ['b', 'safe', "xyz sqlite3 -cmd 'DELETE FROM t' app.db", 'deny'],
  ['b', 'safe', 'xyz sqlite3 app.db "$Q"', 'deny'],
  ['b', 'safe', "docker exec -it db sqlite3 /data/app.db 'DELETE FROM t'", 'deny'],
])

rows('a search or edit pattern that mentions a database command is text, not a command', [
  ['b', 'safe', "sed -i 's/psql -c/psql -X -c/' deploy.sh", 'allow'],
  ['b', 'safe', "sed -n '/psql -c/p' deploy.sh", 'allow'],
  ['b', 'safe', `sed -i 's|mysql -e "DROP|mysql -e "SELECT|' deploy.sh`, 'allow'],
  ['b', 'safe', "awk '/mysql -e/ {print}' deploy.log", 'allow'],
  ['b', 'safe', 'ugrep -r "mysql -e DROP" scripts/', 'allow'],
  ['b', 'safe', "ast-grep -p 'mysql -e $A' scripts", 'allow'],
  ['p', 'safe', 'findstr /s /n "mysql -e DROP" *.sql', 'allow'],
  ['p', 'safe', `Get-Content deploy.sh | sls 'psql -c "DELETE'`, 'allow'],
  ['b', 'bad', 'sed -n p package.json && npm run x', 'deny'],
  ['b', 'safe', "foo 'psql -c \"DELETE FROM t\"'", 'deny'],
])

rows('a value the cmd reading cannot read is not a variable of the database rules', [
  ['b', 'plain', 'ssh h "psql -d %DB% -c \'SELECT 1\'"', 'allow'],
  ['b', 'plain', 'ssh h "mysql %OPTS% -e \'SELECT 1\'"', 'allow'],
  ['b', 'plain', 'ssh h "npx prisma migrate status %X%"', 'allow'],
  ['b', 'plain', 'ssh h "docker volume %X% x"', 'allow'],
  ['b', 'plain', 'ssh h "for /f %i in (x) do psql %i"', 'allow'],
])

rows('a method call is read as a launch only on a launcher', [
  ['p', 'plain', "$app.Run('git push')", 'allow'],
  ['p', 'plain', '$timer.Start(); $x.Run("git push")', 'allow'],
  ['p', 'plain', "$list.Exec('git push')", 'allow'],
  ['p', 'plain', "$s = New-Object -ComObject WScript.Shell; $app.Run('git push')", 'allow'],
  ['p', 'plain', "$s = New-Object -ComObject WScript.Shell; $s.Run('notepad'); $app.Run('git push')", 'allow'],
  ['p', 'plain', "[Diagnostics.Process]::Start('git', 'push')", 'deny'],
])

rows('PowerShell New-Object accepts any prefix of -ComObject and -TypeName', [
  ['p', 'plain', "$s = New-Object -com WScript.Shell; $s.Run('git push')", 'deny'],
  ['p', 'plain', "$s = New-Object -c WScript.Shell; $s.Run('git push')", 'deny'],
  ['p', 'plain', "$s = New-Object -ComObject WScript.Shell; $s.Run('git push')", 'deny'],
  ['p', 'plain', "$s = New-Object -com WScript.Shell; $s.Run('notepad')", 'allow'],
])

rows('PowerShell && chains two statements: the second & is not a call operator', [
  ['p', 'safe', 'npm ci && $env:CI = "1"', 'allow'],
  ['p', 'safe', 'npm run build && $x = 1', 'allow'],
  ['p', 'safe', 'npm run build && $LASTEXITCODE', 'allow'],
  ['p', 'safe', 'dotnet build && $proc.Kill()', 'allow'],
  ['p', 'safe', 'git status && $files.Count', 'allow'],
  ['p', 'safe', 'npm run build & $x = 1', 'allow'],
  ['p', 'safe', 'npm run build && & $exe', 'deny'],
  ['p', 'safe', 'npm run build && & $tools.psql app', 'deny'],
  ['p', 'safe', '$r = & $exe', 'deny'],
  ['p', 'safe', 'return & $exe', 'deny'],
  ['p', 'safe', 'npm run build & & $exe', 'deny'],
  ['p', 'safe', "npm ci &&& ('git') push", 'deny', false],
  ['p', 'safe', 'npm ci && (git) push', 'deny', false],
  ['p', 'safe', 'npm ci &&& $exe', 'deny'],
  ['p', 'safe', 'npm ci && (Get-Date)', 'allow'],
  ['p', 'safe', "Start-Process -FilePath $psql -ArgumentList '= app'", 'deny'],
  ['p', 'safe', "& $psql '=' app", 'deny'],
  ['p', 'safe', 'Start-Process -FilePath $psql = app', 'deny'],
])

rows('a member of a variable is a PowerShell form; in bash $x.y is a variable and literal text', [
  ['b', 'safe', '$name.sh --flag', 'allow'],
  ['b', 'safe', 'for t in lint test; do $t.sh; done', 'allow'],
  ['b', 'safe', 'echo $user.name commit', 'allow', false],
  ['b', 'safe', '"$PSQL" app', 'deny'],
  ['p', 'safe', '& $tools.psql app', 'deny'],
  ['p', 'safe', 'npm run build && $g.exe push', 'deny', false],
  ['p', 'safe', '& $tools.git --% push', 'deny', false],
  ['p', 'safe', 'Start-Process $tools.git push', 'deny', false],
  ['p', 'safe', 'Start-Process -FilePath $tools.git -ArgumentList "push"', 'deny', false],
  ['p', 'safe', 'Start-Process -FilePath $tools.psql -ArgumentList "app"', 'deny'],
  ['p', 'safe', '& $env:t.git push', 'deny', false],
  ['p', 'safe', '& $script:t.psql app', 'deny'],
  ['p', 'safe', '& ${t}.psql app', 'deny'],
])

rows('$(( opens arithmetic only in bash, and only when the inner parenthesis closes at once; otherwise it is a substitution', [
  ['b', 'safe', "cat <<EOF\n$((cd x && git push) 2>&1)\nEOF", 'deny', false],
  ['b', 'safe', "cat <<'EOF'\n$((cd x && git push) 2>&1)\nEOF", 'allow', false],
  ['p', 'safe', 'Write-Output $((git push))', 'deny', false],
  ['p', 'safe', 'Write-Output "$((git push))"', 'deny', false],
  ['p', 'safe', '$x = $((git push))', 'deny', false],
  ['p', 'safe', '$s = @"\n$((git push))\n"@', 'deny', false],
  ['p', 'safe', 'Write-Output "Count: $((Get-ChildItem).Count)"', 'allow'],
  ['p', 'safe', '$n = $((1+2))', 'allow'],
  ['b', 'safe', 'out=$((cd x && git push) 2>&1)', 'deny', false],
  ['b', 'safe', 'echo "$((cd x && git push) 2>&1)"', 'deny', false],
  ['b', 'safe', 'echo $( (cd x && git push) )', 'deny', false],
  ['b', 'safe', 'echo $((1+2))', 'allow'],
  ['b', 'safe', 'echo "$(( (1+2) * 3 ))"', 'allow'],
  ['b', 'safe', 'n=$((n+1)); git status', 'allow'],
])

rows('a pipe into a substitution reaches every command in it', [
  ['b', 'pipesub', 'cat wipe.sql | out=$(cd sub && npm run db)', 'deny'],
  ['b', 'safe', 'cat wipe.sql | out=$(cd infra && psql app)', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | (cd sub && out=$(echo a; npm run db))', 'deny'],
  ['b', 'pipesub', 'cat wipe.sql | out=$(cd sub && npm run build)', 'allow'],
  ['b', 'safe', 'cat wipe.sql | out=$(cd infra && psql app)', 'allow', false],
])

rows('a < file or here-document into a subshell reaches every command in it', [
  ['b', 'pipesub', '(cd sub && npm run db) < wipe.sql', 'deny'],
  ['b', 'safe', '(psql app) < wipe.sql', 'deny'],
  ['b', 'safe', '(cd infra && psql app) < wipe.sql 2>&1', 'deny'],
  ['b', 'safe', '(cd infra && psql app) < wipe.sql > out.log', 'deny'],
  ['b', 'safe', '(psql app; echo done) < wipe.sql', 'deny'],
  ['b', 'safe', "(cd infra && psql app) <<'EOF'\nDELETE FROM t;\nEOF", 'deny'],
  ['b', 'safe', "(cd infra && psql app) <<< 'DELETE FROM t'", 'deny'],
  ['b', 'safe', "(cd infra && psql app) <<'EOF'\nSELECT 1;\nEOF", 'allow'],
  ['b', 'safe', "(cd infra && psql app -c 'SELECT 1') < wipe.sql", 'allow'],
  ['b', 'pipesub', '(cd sub && npm run build) < in.txt > out.txt', 'allow'],
  ['b', 'pipesub', '(cd sub; ls) < /dev/null', 'allow'],
  ['b', 'pipesub', '(cd sub && npm run db) < wipe.sql', 'allow', false],
  ['b', 'safe', 'out=$(psql app) < wipe.sql', 'allow'],
])

rows('parallel fed a here-document or here-string reads its lines as commands', [
  ['b', 'bad', "parallel <<< 'npm run x'", 'deny'],
  ['b', 'bad', 'parallel <<EOF\nnpm run x\nEOF', 'deny'],
  ['b', 'safe', "parallel -j4 <<EOF\npsql app -c 'DELETE FROM t'\nEOF", 'deny'],
  ['b', 'safe', 'parallel < cmds.txt', 'deny'],
  ['b', 'bad', 'parallel <<EOF\necho a\nnpm run tidy\nEOF', 'allow'],
])

rows('programs that never run their arguments, and installer queries, are not read word by word', [
  ['b', 'pi', 'brew install yarn', 'allow'],
  ['b', 'pi', 'sudo apt install yarn', 'allow'],
  ['b', 'pi', 'sudo apt-get install -y yarn', 'allow'],
  ['b', 'pi', 'apt-get -y install yarn', 'allow'],
  ['b', 'pi', 'pacman -S yarn', 'allow'],
  ['b', 'pi', 'brew info yarn', 'allow'],
  ['b', 'pi', 'killall yarn', 'allow'],
  ['b', 'pi', 'ls -l yarn', 'allow'],
  ['b', 'hooks', 'mkdir yarn', 'allow', false],
  ['p', 'pi', 'Get-Command yarn', 'allow'],
  ['p', 'pi', 'Stop-Process -Name yarn', 'allow'],
  ['p', 'pi', 'winget install yarn', 'allow'],
  ['b', 'lar', 'ls vendor/bin/phpunit', 'allow'],
  ['b', 'lar', 'tail -n 20 vendor/bin/phpunit', 'allow'],
  ['b', 'lar', 'diff vendor/bin/phpunit x', 'allow'],
  ['b', 'lar', 'pkill -f "php artisan test"', 'allow'],
  ['b', 'lar', 'chmod +x vendor/bin/phpunit', 'allow'],
  ['b', 'pi', 'with-env yarn', 'deny'],
  ['b', 'pi', 'brew bundle exec yarn', 'deny'],
  ['b', 'hooks', 'with-env yarn', 'deny', false],
  ['b', 'lar', 'foo vendor/bin/phpunit', 'deny'],
  ...['ls', 'stat', 'tail', 'less', 'more', 'diff', 'cmp', 'realpath', 'readlink', 'file', 'wc', 'du', 'mkdir', 'rmdir', 'rm', 'touch', 'chmod', 'chown', 'code', 'pgrep', 'pkill', 'killall'].map(
    (p): Row => ['b', 'lar', `${p} vendor/bin/phpunit`, 'allow'],
  ),
  ...['Get-Command', 'gcm', 'Stop-Process', 'spps', 'Get-Process', 'gps', 'Test-Path'].map((p): Row => ['p', 'lar', `${p} vendor/bin/phpunit`, 'allow']),
  ...['brew', 'apt', 'apt-get', 'aptitude', 'choco', 'scoop', 'winget', 'dnf', 'yum', 'apk', 'port', 'snap', 'zypper'].map((p): Row => ['b', 'pi', `${p} install yarn`, 'allow']),
  ...['uninstall', 'reinstall', 'remove', 'purge', 'upgrade', 'update', 'info', 'show', 'search', 'list', 'add', 'del'].map((v): Row => ['b', 'pi', `brew ${v} yarn`, 'allow']),
  ['b', 'pi', 'pacman -R yarn', 'allow'],
  ['b', 'pi', 'pacman -Qi yarn', 'allow'],
  ['b', 'pi', 'pacman --sync yarn', 'deny'],
  ['b', 'pi', 'brew $VERB yarn', 'deny'],
  ...['head', 'cp', 'mv', 'basename', 'dirname', 'nl', 'od', 'xxd', 'sha256sum', 'shasum', 'md5sum', 'base64', 'dir'].map((p): Row => ['b', 'lar', `${p} vendor/bin/phpunit`, 'allow']),
  ...['Get-Content', 'gc', 'Get-ChildItem', 'gci', 'Get-Item', 'gi', 'Remove-Item', 'ri', 'del', 'Copy-Item', 'cpi', 'Move-Item', 'mi', 'Get-Help'].map(
    (p): Row => ['p', 'lar', `${p} vendor/bin/phpunit`, 'allow'],
  ),
  ['b', 'lar', 'sort vendor/bin/phpunit', 'deny'],
  ['b', 'lar', 'tar cf x.tar vendor/bin/phpunit', 'deny'],
])

rows('a database tool refuses only an argument written to expand to several words', [
  ['b', 'plain', 'psql "$@"', 'deny'],
  ['b', 'plain', 'psql $*', 'deny'],
  ['b', 'plain', 'psql "${a[@]}"', 'deny'],
  ['b', 'plain', 'psql ${a[*]}', 'deny'],
  ['b', 'plain', 'psql ${!a[@]}', 'deny'],
  ['b', 'plain', 'psql "${!a[@]}"', 'deny'],
  ['b', 'plain', 'psql ${!a[*]}', 'deny'],
  ['b', 'plain', 'psql ${a[@]}', 'deny'],
  ['b', 'plain', 'psql $(cat args.txt)', 'deny'],
  ['b', 'plain', 'psql `cat args.txt`', 'deny'],
  ['b', 'plain', 'psql $X$Y', 'deny'],
  ['p', 'plain', 'psql @args', 'deny'],
  ['p', 'plain', "& psql @('-c','DELETE FROM users')", 'deny'],
  ['p', 'plain', 'psql (Get-Content args.txt)', 'deny'],
  ['p', 'plain', 'psql $(Get-Content args.txt)', 'deny'],
  ['p', 'plain', 'psql $x,$y', 'deny'],
  ['p', 'plain', 'psql -d app, $x', 'deny'],
  ['b', 'plain', 'psql $ARGS', 'allow'],
  ['b', 'plain', 'psql "$X" app', 'allow'],
  ['b', 'plain', 'psql $DATABASE_URL', 'allow'],
  ['b', 'plain', 'psql ${DATABASE_URL}', 'allow'],
  ['b', 'plain', 'psql "$1"', 'allow'],
  ['b', 'plain', 'psql $1', 'allow'],
  ['b', 'plain', 'psql "${a[*]}"', 'allow'],
  ['b', 'plain', 'psql "$(cat args.txt)"', 'allow'],
  ['b', 'plain', "mysql -u $DB_USER -p$DB_PASS $DB_NAME -e 'SELECT 1'", 'allow'],
  ['b', 'plain', "redis-cli -h $REDIS_HOST ping", 'allow'],
  ['p', 'plain', 'psql $x', 'allow'],
  ['p', 'plain', 'psql "$x"', 'allow'],
  ['p', 'plain', "psql -d $env:PGDATABASE -c 'SELECT 1'", 'allow'],
  ['p', 'plain', "psql -d $db.Name -c 'SELECT 1'", 'allow'],
  ['p', 'plain', 'psql $args[0]', 'allow'],
  ['p', 'plain', 'psql "@args"', 'allow'],
  ['p', 'plain', 'psql "$(Get-Content args.txt)"', 'allow'],
])

rows('a migration tool reads a variable as its verb only while the words before it can still begin a refused verb', [
  ['b', 'plain', 'goose postgres "$DATABASE_URL" status', 'allow'],
  ['b', 'plain', 'goose -dir db/migrations create "$NAME" sql', 'allow'],
  ['b', 'plain', 'npx knex migrate:make "$NAME"', 'allow'],
  ['b', 'plain', 'dbmate new "$NAME"', 'allow'],
  ['b', 'plain', 'npx typeorm migration:create "src/migrations/$NAME"', 'allow'],
  ['b', 'plain', 'npx wrangler d1 execute "$DB" --command \'SELECT 1\'', 'allow'],
  ['b', 'plain', 'npx wrangler d1 migrations list "$DB"', 'allow'],
  ['b', 'plain', 'alembic revision -m "$MSG"', 'allow'],
  ['b', 'plain', 'npx drizzle-kit generate --name "$NAME"', 'allow'],
  ['b', 'plain', 'npx sqlx migrate add "$NAME"', 'allow'],
  ['b', 'plain', 'npx prisma "$X"', 'deny'],
  ['b', 'plain', 'npx prisma migrate "$X"', 'deny'],
  ['b', 'plain', 'npx prisma MIGRATE "$X"', 'deny'],
  ['b', 'plain', 'supabase db "$X"', 'deny'],
  ['b', 'plain', 'supabase "$X"', 'deny'],
  ['b', 'plain', 'npx wrangler d1 "$X"', 'deny'],
  ['b', 'plain', 'npx wrangler d1 migrations "$X"', 'deny'],
  ['b', 'plain', 'sqlx database "$X"', 'deny'],
  ['b', 'plain', 'alembic "$X"', 'deny'],
  ['b', 'plain', 'npx drizzle-kit "$X"', 'deny'],
  ['b', 'plain', 'goose -dir db/migrations "$CMD"', 'deny'],
  ['b', 'plain', 'goose -dir db/migrations postgres "$DATABASE_URL" up', 'deny'],
])

rows('the body fed to ssh, su, script, wsl or a distro launcher with no command is the script of the shell it opens', [
  ['b', 'safe', "ssh deploy@prod <<'EOF'\ncd /var/www/app && git push origin main\nEOF", 'deny', false],
  ['b', 'safe', "ssh -i key.pem -p 2222 deploy@prod <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "ssh deploy@prod <<< 'git push origin main'", 'deny', false],
  ['b', 'safe', "ssh prod <<'EOF'\ngit^ push\nEOF", 'deny', false],
  ['b', 'bad', "ssh prod <<'EOF'\nnpm run x\nEOF", 'allow', false],
  ['b', 'safe', "ssh prod <<'EOF'\npsql app -c 'DELETE FROM users'\nEOF", 'deny'],
  ['b', 'safe', "ssh prod <<'EOF'\npsql app -c 'DELETE FROM users'\nEOF", 'allow', false],
  ['b', 'safe', "sudo su - postgres <<'EOF'\npsql app -c 'DELETE FROM users'\nEOF", 'deny'],
  ['b', 'safe', "su deploy <<< 'git push'", 'deny', false],
  ['b', 'safe', "script -q /dev/null <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "wsl <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "wsl -d Ubuntu <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'bad', "wsl <<'EOF'\nnpm run x\nEOF", 'deny', false],
  ['b', 'bad', "wsl --cd /srv <<'EOF'\nnpm run x\nEOF", 'allow', false],
  ['b', 'safe', "ubuntu <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "ubuntu -c 'git push'", 'deny', false],
  ['b', 'safe', "ubuntu2204.exe -c 'git push'", 'deny', false],
  ['b', 'safe', "ssh prod <<'EOF'\nls -la\nEOF", 'allow'],
  ['b', 'safe', "su - postgres <<'EOF'\npsql app -c 'SELECT 1'\nEOF", 'allow'],
  ['b', 'safe', "wsl <<'EOF'\nls\nEOF", 'allow'],
  ['b', 'safe', "ubuntu -c 'ls -la'", 'allow'],
  ['b', 'safe', 'ssh prod < deploy.sh', 'allow'],
  ['b', 'safe', "ssh prod cat <<'EOF'\ngit push\nEOF", 'allow'],
])

rows('PowerShell statements after && are also read as if && were a plain separator', [
  ['p', 'lar', 'composer install && $out = php artisan test', 'deny'],
  ['p', 'safe', 'git status && $x = psql app -c "DELETE FROM t"', 'deny'],
  ['p', 'safe', 'npm ci && $o = npx prisma migrate reset --force', 'deny'],
  ['p', 'bad', 'npm ci && $out = npm run x', 'deny', false],
  ['p', 'bad', 'npm ci && return npm run x', 'deny', false],
  ['p', 'bad', 'npm ci &&& $o = npm run x', 'deny', false],
  ['p', 'L', 'composer install && $env:DB_DATABASE = "prod"; php artisan test', 'deny'],
  ['p', 'L', 'composer install && Set-Item -Path env:DB_DATABASE -Value prod; php artisan test', 'deny'],
  ['p', 'L', 'composer install && cd env:; php artisan test', 'deny'],
  ['p', 'L', 'composer install && php artisan test', 'allow'],
  ['p', 'safe', 'npm ci && & (Get-Command git) push', 'deny', false],
  ['p', 'safe', "npm ci && & ('git') push", 'deny', false],
  ['p', 'bad', 'npm ci && $out = npm run tidy', 'allow', false],
  ['p', 'safe', 'npm ci && $env:CI = "1"; npm run build', 'allow'],
  ['p', 'safe', 'npm ci && & (Get-Command node) --version', 'allow', false],
])

rows('a $(( that is not arithmetic keeps the reading main gives the substitutions inside it', [
  ['b', 'safe', "echo $((echo '$(git push)') )", 'deny', false],
  ['b', 'safe', "x=$((echo '$(git push)') )", 'deny', false],
  ['b', 'safe', `echo "$((echo '$(git push)') )"`, 'deny', false],
  ['b', 'safe', "cat <<EOF\n$((echo '$(git push)') )\nEOF", 'deny', false],
  ['p', 'safe', "Write-Output $(('$(git push)'))", 'deny', false],
  ['b', 'safe', 'echo $((1 + 2))', 'allow', false],
])

rows('a database tool also refuses ${…} forms that can expand to several words, and the first item of a comma list', [
  ['b', 'plain', 'psql ${*}', 'deny'],
  ['b', 'plain', 'psql ${*:2}', 'deny'],
  ['b', 'plain', "psql ${X:--c 'DELETE FROM t'}", 'deny'],
  ['b', 'plain', 'psql ${X:-a b}', 'deny'],
  ['b', 'plain', 'psql ${X:-$(cat a)}', 'deny'],
  ['b', 'plain', 'psql ${X:-$Y}', 'deny'],
  ['p', 'plain', 'psql $x, app', 'deny'],
  ['p', 'plain', 'npx prisma migrate a,$x', 'deny'],
  ['p', 'plain', 'npx psql a,$x', 'deny'],
  ['b', 'plain', 'psql -h ${PGHOST:-localhost}', 'allow'],
  ['b', 'plain', 'psql ${a[0]}', 'allow'],
  ['b', 'plain', 'psql ${X%/}', 'allow'],
  ['b', 'plain', 'psql "${*}"', 'allow'],
  ['p', 'plain', 'psql ${env:PGDATABASE}', 'allow'],
  ['p', 'plain', 'psql "$x", app', 'allow'],
])

rows('ssh options after the host still leave the body as the remote script', [
  ['b', 'safe', "ssh deploy@prod -i key.pem <<'EOF'\npsql app -c 'DELETE FROM users'\nEOF", 'deny'],
  ['b', 'safe', "ssh prod -T <<'EOF'\npsql app -c 'DELETE FROM users'\nEOF", 'deny'],
  ['b', 'safe', "ssh prod -P tag <<'EOF'\npsql app -c 'DELETE FROM users'\nEOF", 'deny'],
  ['b', 'safe', "ssh prod -p 2222 -- <<'EOF'\npsql app -c 'DELETE FROM t'\nEOF", 'deny'],
  ['b', 'safe', "ssh prod -o BatchMode=yes <<'EOF'\nls\nEOF", 'allow'],
])

rows('a script read from a here-document is read line by line, not searched for git as the input of each of its commands', [
  ['b', 'safe', "ssh prod <<'EOF'\ncd /srv/app && git pull --ff-only\nEOF", 'allow', false],
  ['b', 'safe', "ssh prod <<'EOF'\ncd /var/www/app\ngit pull --ff-only\nnpm ci\npm2 restart app\nEOF", 'allow', false],
  ['b', 'safe', "bash <<'EOF'\ncd x; git pull --ff-only\nEOF", 'allow', false],
  ['b', 'safe', "ssh prod <<'EOF'\neval 'pm2 restart app'\ngit pull --ff-only\nEOF", 'allow', false],
  ['b', 'safe', "bash <<'EOF'\neval 'pm2 restart app'\ngit pull --ff-only\nEOF", 'allow', false],
  ['b', 'safe', "su - deploy <<'EOF'\ncd ~/app && git pull --ff-only\nEOF", 'allow', false],
  ['b', 'safe', "wsl <<'EOF'\ncd ~/app && git pull --ff-only\nEOF", 'allow', false],
  ['b', 'safe', "ssh prod <<'EOF'\npsql app\nDELETE FROM users;\nEOF", 'deny'],
  ['b', 'safe', "bash <<'EOF'\npsql app\nDELETE FROM users;\nEOF", 'deny'],
  ['b', 'safe', "ssh prod <<'EOF'\ncd /srv/app && git push\nEOF", 'deny', false],
])

rows('sudo -i or -s, doas -s and a pipe into wsl, a distro launcher or script with no command run the shell that reads the body or the pipe', [
  ['b', 'safe', "sudo -i <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "sudo -s <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "sudo -u deploy -i <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "sudo -Hi <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "sudo --login <<< 'git push'", 'deny', false],
  ['b', 'safe', "doas -s <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "ssh prod sudo -i <<'EOF'\ngit push\nEOF", 'deny', false],
  ['b', 'safe', "echo 'git push' | sudo -i", 'deny', false],
  ['b', 'safe', "echo 'git push' | wsl", 'deny', false],
  ['b', 'safe', "echo 'git push' | ubuntu", 'deny', false],
  ['b', 'safe', "echo 'git push' | script -q x.log", 'deny', false],
  ['p', 'safe', "'git push' | wsl", 'deny', false],
  ['b', 'safe', "sudo -i <<'EOF'\nls\nEOF", 'allow', false],
  ['b', 'safe', 'sudo -i git status', 'allow', false],
  ['b', 'safe', 'echo hi | sudo tee /etc/x', 'allow', false],
  ['b', 'safe', 'echo hi | wsl -e cat', 'allow', false],
  ['b', 'safe', "echo x | script -c 'wc -l' out.log", 'allow', false],
])

rows('BSD script runs the command after its file', [
  ['b', 'safe', "script -q /dev/null psql app -c 'DELETE FROM t'", 'deny'],
  ['b', 'bad', 'script -q /dev/null npm run x', 'deny', false],
  ['b', 'safe', 'script -q /dev/null ls -la', 'allow'],
  ['b', 'safe', "script -c 'ls' out.log", 'allow'],
])

rows('a word that only names ssh, su, script, wsl or a distro launcher is not read as one', [
  ['b', 'safe', 'cat log | grep wsl', 'allow', false],
  ['b', 'safe', 'cat log | grep ubuntu', 'allow', false],
  ['b', 'safe', 'cat log | grep script', 'allow', false],
  ['b', 'safe', "grep -c ubuntu <<'EOF'\ngit push\nEOF", 'allow', false],
  ['b', 'safe', "grep su <<'EOF'\ngit push\nEOF", 'allow', false],
  ['b', 'safe', "grep wsl <<'EOF'\ngit push\nEOF", 'allow', false],
  ['b', 'safe', "grep script <<'EOF'\ngit push\nEOF", 'allow', false],
  ['b', 'safe', "grep ssh host <<'EOF'\ngit push\nEOF", 'allow', false],
  ['b', 'safe', "grep ubuntu -c 'git push' log.txt", 'allow', false],
])

rows('wsl --parent-console is read as a flag, as 2.27.0 reads it, and also as an option that takes a value', [
  ['b', 'bad', 'wsl --parent-console npm run x', 'deny', false],
  ['p', 'bad', 'wsl --parent-console npm run x', 'deny', false],
  ['b', 'bad', 'wsl --parent-console yarn x', 'deny', false],
  ['b', 'plain', 'wsl --parent-console psql -c "DROP TABLE x"', 'deny'],
  ['b', 'bad', 'wsl --parent-console 1234 npm run x', 'deny', false],
  ['b', 'plain', 'wsl --parent-console 1234 psql -c "DROP TABLE x"', 'deny'],
  ['b', 'bad', 'wsl -d Ubuntu --parent-console 7 npm run x', 'deny', false],
  ['b', 'bad', 'wsl --parent-console echo npm run x', 'deny', false],
  ['b', 'bad', 'wsl --parent-console echo npm run tidy', 'allow', false],
  ['b', 'plain', 'wsl --parent-console uname -a', 'allow', false],
  ['b', 'plain', 'wsl --parent-console 1234 uname -a', 'allow', false],
])

rows('the words after an exec runner are read once per state, not once per path that reaches them', [
  ['b', 'bad', 'foo npx a npx a npm run x', 'deny', false],
  ['b', 'bad', 'foo npx a npx a npm run tidy', 'allow', false],
  ['b', 'mono', 'foo npx npm run x; cd packages/a && foo npx npm run x', 'deny', false],
  ['b', 'mono', 'foo npx npm run x; cd packages/b && foo npx npm run x', 'allow', false],
  ['b', 'bad', 'foo npx npm run tidy; echo x > package.json; foo npx npm run tidy', 'deny', false],
  ['b', 'bad', 'foo npx npm run tidy; foo npx npm run tidy', 'allow', false],
  ['b', 'safe', `foo${' npx a'.repeat(40)}`, 'allow', false],
  ['b', 'safe', `hyperfine "${'npx a '.repeat(21)}"`, 'allow', false],
])

rows('a $(( that is not arithmetic is read inside another one up to the nesting limit', [
  ['b', 'safe', 'x $((a) && y $((a) && echo))', 'allow', false],
  ['b', 'safe', 'x $((a) && y $((a) && y $((a) && echo)))', 'allow', false],
  ['b', 'safe', 'x "$((a) && y "$((a) && echo)")"', 'allow', false],
  ['b', 'safe', 'x $((a) && y $((a) && git push))', 'deny', false],
  ['b', 'safe', `x ${'$((a) && y '.repeat(7)}git push${')'.repeat(7)}`, 'deny', false],
  ['b', 'safe', `cat <<EOF\n${'$((a) && echo)\n'.repeat(9)}$((cd x && git push) 2>&1)\nEOF`, 'deny', false],
  ['b', 'safe', `cat <<EOF\n${'$((a) && echo)\n'.repeat(9)}$((cd x && git status) 2>&1)\nEOF`, 'allow', false],
])

rows('inside an open $((, a read that starts in a quote stops at its end, so what follows is still read', [
  ['b', 'bad', "cat <<E\n$((cd x) && echo 'a $( b' )\n$(git push)\nE", 'deny', false],
  ['b', 'bad', "cat <<E\n$((cd x) && echo 'don`t' )\n$(git push)\nE", 'deny', false],
  ['b', 'bad', "echo ${a:-$((cd x) && echo 'a $( b' ) $(git push)}", 'deny', false],
  ['b', 'bad', `cat <<< "$((cd x) && echo 'a $( b' ) $(git push)"`, 'deny', false],
  ['b', 'bad', "cat <<E\n$((cd x) && echo 'a $( b' ) $(npm run x)\nE", 'deny', false],
  ['b', 'plain', "cat <<E\n$((cd x) && echo 'a $( b' ) $(psql -c 'drop table users')\nE", 'deny'],
  ['p', 'bad', `$x = @"\n$((cd x) ; echo 'a $( b' )\n$(git push)\n"@`, 'deny', false],
  ['b', 'bad', `cat <<E\n${'$((cd a) && echo '.repeat(7)}'$((cd y) '${')'.repeat(7)}\n$((git push) )\nE`, 'deny', false],
  ['b', 'bad', "cat <<E\n$((cd x) && echo 'a $( b' )\n$(git status)\nE", 'allow', false],
])

rows('a call that writes a package file or changes folder is judged again each time it appears', [
  ['b', 'shop', 'npx concurrently "npm pkg set scripts.build=x"; npx concurrently "npm pkg set scripts.build=x" "npm run build"', 'deny', false],
  ['b', 'shop', 'npx concurrently "npx cd sub"; npx concurrently "npx cd sub" "npm run y"', 'deny', false],
  ['b', 'shop', 'npx concurrently "npx pushd sub"; npx concurrently "npx pushd sub" "npm run y"', 'deny', false],
  ['p', 'shop', 'npx concurrently "npx cd sub"; npx concurrently "npx cd sub" "npm run y"', 'deny', false],
  ['b', 'shop', 'npx concurrently "npx cd sub"; npx concurrently "npx cd sub" "npm run build"', 'allow', false],
])

rows('wsl skips ~ or a leading GUID also when it reads --parent-console as a flag', [
  ['b', 'plain', "wsl ~ --parent-console psql -c 'drop table x'", 'deny'],
  ['p', 'plain', "wsl ~ --parent-console psql -c 'drop table x'", 'deny'],
  ['b', 'plain', "wsl {12345678-1234-1234-1234-123456789abc} --parent-console psql -c 'drop table x'", 'deny'],
  ['b', 'plain', 'wsl ~ --parent-console uname -a', 'allow'],
])

rows('a text with $(( is also read with the rule 2.27.0 gives it, and its substitutions are read both ways', [
  ['p', 'safe', '"$((" git push', 'deny', false],
  ['p', 'safe', '$((${) git push', 'deny', false],
  ['p', 'safe', '$(() "git push', 'deny', false],
  ['p', 'safe', "$(()('git push", 'deny', false],
  ['p', 'safe', "$((<<') git push", 'deny', false],
  ['p', 'safe', '"$((" git(', 'deny', false],
  ['b', 'safe', '"$(()" git push', 'deny', false],
  ['b', 'safe', '$(()`)git push', 'deny', false],
  ['b', 'safe', "(()$(() 'git push", 'deny', false],
  ['b', 'safe', `"$(('" git push ')(`, 'deny', false],
  ['b', 'safe', '=$(()((${', 'deny', false],
  ['b', 'safe', '"$(()")${', 'deny', false],
  ['b', 'safe', '<<E\n)x=$(()`x=})$(cd x))$(cd x', 'deny', false],
  ['b', 'safe', '<<E\n))<<E\n; 1+2)$(()(x=x=`))) git push ', 'deny', false],
  ['b', 'safe', '$((; <<E\n$(()x=`echo );  git push $(( git push  $(($(( && `\nE\n', 'deny', false],
  ['b', 'safe', 'x=x=)echo ``))x=\\$\\) && \nE\nx=${$(($x=` && x=$(()())$)) git push ', 'deny', false],
  ['p', 'L', `"$((" ; $env:DB_CONNECTION = 'mysql' ; php artisan test`, 'deny'],
  ['b', 'shop', 'cat <<E\n$(cd sub; "$(()")\nE\nnpm run x', 'deny', false],
  ['b', 'shop', 'npm run build; npm pkg set scripts.build=x; "$(()"', 'allow', false],
  ['b', 'shop', `eval "\\"\\$(('\\" ; npm pkg set scripts.build=x ; ')(' "; npm run build`, 'deny', false],
  ['b', 'shop', `bash -c "\\"\\$(('\\" ; npm pkg set scripts.build=x ; ')(' "; npm run build`, 'deny', false],
  ['b', 'shop', `cat <<E\n$("$(('" ; npm pkg set scripts.build=x ; ')(' )\nE\nnpm run build`, 'deny', false],
  ['b', 'shop', `bash <<'E'\n"$(('" ; npm pkg set scripts.build=x ; ')(' \nE\nnpm run build`, 'deny', false],
  ['p', 'shop', `pwsh -c '"$((" ; npm pkg set scripts.build=x ; "))"' ; npm run build`, 'deny', false],
  ['b', 'shop', `bash -c "\\"\\$(('\\" ; cd \\"\\$X\\" ; npm pkg set scripts.build=x ; ')(' "; npm run build`, 'deny', false],
  ['b', 'gi', 'echo $((a) ; export GIT_TEMPLATE""_DIR=x ; echo ) ; npm run i', 'deny', false],
  ['b', 'gi', 'echo $((a) ; HO""ME=x ; echo ) ; npm run i', 'deny', false],
  ['p', 'gi', `"$((" ; $env:HO''ME = 'x' ; "))" ; npm run i`, 'deny', false],
  ['p', 'L', `"$((" ; $env:DB_CONNECTION = 'mysql' ; "))" ; npm run t`, 'deny'],
  ['b', 'gi', 'echo $((a) ; echo ) ; npm run i', 'allow', false],
  ['p', 'safe', '"$(( 1 ))" ; git status', 'allow', false],
  ['p', 'safe', '$((1+2)) ; git status', 'allow', false],
  ['b', 'safe', 'echo "$((1+2))" && git status', 'allow', false],
  ['b', 'safe', 'cat <<E\n$((1+2))\nE\ngit status', 'allow', false],
])

rows('the memo of the words after an exec runner keeps apart the dialect and the && reading of a text', [
  ['p', 'L', `npm ci && $env:DB_CONNECTION = 'mysql' ; foo npx -c phpunit`, 'deny'],
  ['b', 'Ls1', 'npm run s1', 'deny'],
  ['p', 'Ls1', 'npm run s1', 'deny'],
  ['p', 'L', `npm ci && $env:APP_NAME = 'x' ; foo npx -c phpunit`, 'allow'],
])

rows('readings ADR-051 names that no other row pins', [
  ['b', 'bad', "find . -ok npm run x ';'", 'deny'],
  ['b', 'mono', "find . -name package.json -okdir npm run x ';'", 'deny'],
  ['b', 'L', 'npx dotenvx run -- php artisan test', 'deny'],
  ['b', 'safe', "foo psql -h localhost -U me app -c 'DELETE FROM t'", 'deny'],
  ['b', 'safe', "foo mysql --init-command='DELETE FROM t' app", 'deny'],
  ['b', 'bad', "git -ccore.pager='npm run x' log", 'deny'],
  ['p', 'safe', "Get-Content x.sql | iex 'psql app'", 'deny'],
  ['b', 'safe', "cat x.sql | git submodule foreach 'psql app'", 'deny'],
  ['b', 'safe', 'cat x.sql | git bisect run psql app', 'deny'],
  ['p', 'lar', '$runners = phpunit, pest', 'allow'],
])

describe('a refusal by an older reading keeps its reason when a newer reading also refuses', () => {
  it.each([
    ['b', 's2', 'cd bad && echo "$(npm run x)" && git push', false, /^`git push` from the terminal is refused/],
    ['b', 'plain', "sudo \"$P\" -c 'x' && git push", true, /^`git push` from the terminal is refused/],
    ['b', 'plain', 'docker volume "$V" x; git push', true, /^`git push` from the terminal is refused/],
    ['p', 's2', 'Write-Output $($o = npm run x); git push', false, /^`git push` from the terminal is refused/],
    ['p', 'shop', '$o = npm run x; git commit -m y', true, /^`git commit` from the terminal is refused/],
    ['b', 'shop', "pwsh -c '$o = npm run x'; git push", true, /^`git push` from the terminal is refused/],
    ['p', 'shop', "pwsh -c '$o = npm run x' ; git push", true, /^`git push` from the terminal is refused/],
    ['b', 'pipesub', "bash -c 'cat wipe.sql | (cd sub && npm run db)'; git push", true, /^`git push` from the terminal is refused/],
    ['b', 'safe', "ssh prod <<'EOF'\npsql app -c 'DELETE FROM t'\nEOF\ngit push", true, /^`git push` from the terminal is refused/],
    ['b', 'plain', 'psql "$@"; git push', true, /^`git push` from the terminal is refused/],
    ['b', 'plain', 'npx prisma migrate "$X"; git push', true, /^`git push` from the terminal is refused/],
    ['p', 'bad', 'npm ci && $out = npm run x; git push', false, /^`git push` from the terminal is refused/],
    ['b', 'safe', "sudo -i <<'EOF'\ngit commit -m x\nEOF\ngit push", true, /^`git push` from the terminal is refused/],
    ['b', 'plain', "\"$P\" -c 'x'", true, /the program name '\$P' comes from a variable/],
    ['b', 'plain', 'docker volume "$V" x', true, /the `docker` command or task '\$V' comes from a variable/],
  ] as const)('%s %s: %s', (d, f, command, database, reason) => {
    const v = judge(d, f, command, database)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(reason)
  })
})

describe('input built to be slow in the new readings is judged in bounded time', () => {
  const timed = (d: Row[0], f: Fixture, command: string) => {
    const start = performance.now()
    const v = judge(d, f, command)
    return { verdict: v.verdict, ms: performance.now() - start }
  }
  const json = (n: number): string => {
    let s = '{'
    for (let i = 0; s.length < n; i++) s += `"k${i}": {"S": "value number ${i} here"}, `
    return s + '"z": 1}'
  }
  const repeat = (p: string, n: number): string => p.repeat(Math.ceil(n / p.length))

  it('a run-s glob that backtracks against a long script name', () => {
    const r = timed('b', 'redos', `npx run-s '${'*a'.repeat(24)}*b'`)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS)
    expect(judge('b', 'redos', "npx run-s '*x'").verdict).toBe('deny')
    expect(judge('b', 'redos', "npx run-s '{aaaaaaaaaaaaaaaaaaaaaaaaaa,build}'").verdict).toBe('allow')
    expect(judge('b', 'redos', "npx run-s '{aaaaaaaaaaaaaaaaaaaaaaaaaa,x}'").verdict).toBe('deny')
  })

  it('a run-s brace pattern that multiplies a long literal', () => {
    const r = timed('b', 'redos', `npx run-s '${'{a,b}'.repeat(8)}${'x'.repeat(60000)}'`)
    expect(r.ms).toBeLessThan(BOUND_MS)
    expect(judge('b', 'redos', `npx run-s '${'{a,b}'.repeat(8)}x'`).verdict).toBe('allow')
  })

  it('a run-s brace pattern nested thousands deep', () => {
    const r = timed('b', 'redos', `npx run-s '${'{'.repeat(8000)}a${'}'.repeat(8000)}'`)
    expect(r.verdict).toBe('deny')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it.each([
    ['forty exec runner words', `foo${' npx a'.repeat(40)}`, 'allow'],
    ['exec runner words in a quoted argument', `aws sns publish --topic-arn x --message "CI ran${' npx prettier'.repeat(30)}"`, 'allow'],
  ] as const)('%s', (_name, command, verdict) => {
    const r = timed('b', 'safe', command)
    expect(r.verdict).toBe(verdict)
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it('a hundred and fifty identical substitutions of exec runner words', () => {
    const r = timed('b', 'safe', `echo ${`$(foo${' npx a'.repeat(60)}) `.repeat(150)}`)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it('two thousand different substitutions of an exec runner on a 34 KB line', () => {
    const r = timed('b', 'safe', `echo ${Array.from({ length: 2000 }, (_, i) => `$(foo npx a${String(i).padStart(4, '0')})`).join(' ')}`)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it('parallel filling a template of eight thousand {} with six inputs of 8 KB is refused by size in bounded time', () => {
    const inputs = Array.from({ length: 6 }, (_, i) => `${String(i).padStart(4, '0')}${'v'.repeat(7996)}`).join(' ')
    const start = performance.now()
    const v = judge('b', 'safe', `parallel 'foo npx x; echo ${'{}'.repeat(8000)}' ::: ${inputs}`)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' ? v.reason : '').toMatch(/parallel.*too long to judge/)
    expect(performance.now() - start).toBeLessThan(BOUND_MS)
    expect(judge('b', 'safe', "parallel 'foo npx x; echo {}' ::: a b").verdict).toBe('allow')
    expect(judge('b', 'bad', "parallel 'npm run {}' ::: x").verdict).toBe('deny')
  })

  it('a cmd for line filling an item of 16 KB into sixteen thousand references is refused by size in bounded time', () => {
    const line = `cmd "for %i in (${'A'.repeat(16000)}) do echo ${'%i'.repeat(16000)}"`
    for (const command of [line, `${line} & git push`]) {
      const start = performance.now()
      const v = judge('b', 'safe', command)
      expect(v.verdict).toBe('deny')
      expect(v.verdict === 'deny' ? v.reason : '').toMatch(/cmd `for` line.*too long to judge/)
      expect(performance.now() - start).toBeLessThan(BOUND_MS)
    }
    expect(judge('b', 'safe', 'cmd "for %i in (a b) do echo x"').verdict).toBe('allow')
    expect(judge('b', 'safe', 'cmd "for %i in (push) do git %i"').verdict).toBe('deny')
  })

  it.each([
    [
      'a 64 KB cmd text whose builtin lines and variants multiply its readings',
      (() => {
        const t = `call cd /x & call ${Array(54).fill('a/b').join(' ')} a/${'b'.repeat(60000)} (y) x %a% x %b% x !c! x ||||||||||||||||| "&" ${'^'.repeat(4096)} x`
        return `cmd "${t.replace(/[\\"$`]/g, '\\$&')}" & git push`
      })(),
    ],
    ['a cmd /c call line of sixty-three words of a thousand quotes', `cmd /c "call ${Array(63).fill("'".repeat(1000)).join(' ')}" & git push`],
  ])('%s, before a git push, is refused by the size of its readings before the time budget runs out', (_name, command) => {
    const start = performance.now()
    const v = judge('b', 'safe', command)
    expect(v.verdict === 'deny' ? v.reason : '').toMatch(/^the ways cmd may read the text in this command are over 16 MiB together/)
    expect(performance.now() - start).toBeLessThan(HEAVY_MS)
  })

  it('a thousand sudo before a thousand settings, after a cmd text, before a git push, is refused in bounded time', () => {
    const start = performance.now()
    expect(judge('b', 'safe', `cmd /c echo hi; ${'sudo '.repeat(1000)}${'DB_URL=x '.repeat(1000)}true & git push`).verdict).toBe('deny')
    expect(performance.now() - start).toBeLessThan(BOUND_MS)
  })

  it('a 20 KB here-document for ssh with a for line of two items is allowed: only what filling adds counts toward the 64 KiB', () => {
    const command = `ssh winhost <<'EOF'\n${'echo x\n'.repeat(2800)}for %%i in (a b) do echo %%i\nEOF`
    const start = performance.now()
    expect(judge('b', 'safe', command).verdict).toBe('allow')
    expect(performance.now() - start).toBeLessThan(HEAVY_MS)
  })

  it('fifteen hundred package-file writes under a 4 KB folder, then four thousand cmd words, then a git push, are judged to the git push without memo keys copying the writes', () => {
    const writes = 'echo x' + Array.from({ length: 1500 }, (_, i) => ` >${i.toString(36)}/package.json`).join('')
    const command = `cd /${'a'.repeat(4000)}; ${writes}; ${Array.from({ length: 4000 }, (_, i) => `cmd ${i.toString(36)}`).join('; ')}; git push`
    const start = performance.now()
    const v = judge('b', 'safe', command)
    expect(v.verdict === 'deny' ? v.reason : '').toMatch(/^`git push` from the terminal is refused/)
    expect(performance.now() - start).toBeLessThan(HEAVY_MS)
  })

  it('a .NET launcher naming a ProcessStartInfo of 36,000 characters 3600 times is refused by size; a plain one is still read', () => {
    const start = performance.now()
    const v = judge('b', 'safe', `pwsh <<'EOF'\n$a=[diagnostics.processstartinfo]::new('${'x'.repeat(36000)}');echo '[diagnostics.process]::start(${Array(3600).fill('$a').join(',')})'\nEOF`)
    expect(v.verdict === 'deny' ? v.reason : '').toMatch(/^the commands a \.NET launcher builds here from a ProcessStartInfo are over 64 KiB/)
    expect(performance.now() - start).toBeLessThan(BOUND_MS)
    expect(judge('b', 'safe', `pwsh <<'EOF'\n$a=[diagnostics.processstartinfo]::new('git push');[diagnostics.process]::start($a)\nEOF`).verdict).toBe('deny')
  })

  it('a PowerShell statement of 21,600 glued assignments is refused in bounded time; 64 are still read', () => {
    const start = performance.now()
    const v = judge('b', 'safe', `pwsh -c '${'$a='.repeat(21600)} && x'`)
    expect(v.verdict === 'deny' ? v.reason : '').toMatch(/^a PowerShell statement assigns more than 64 times in a row/)
    expect(performance.now() - start).toBeLessThan(BOUND_MS)
    expect(judge('p', 'safe', `${'$a='.repeat(64)}1; echo ok`).verdict).toBe('allow')
    expect(judge('p', 'safe', `${'$a='.repeat(65)}1; echo ok`).verdict).toBe('deny')
    expect(judge('p', 'safe', `${'$a='.repeat(3)}git push`).verdict).toBe('deny')
  })

  it('a $(( that is not arithmetic, nested twelve thousand deep, is refused with the nesting reason', () => {
    const start = performance.now()
    const v = judge('b', 'safe', '$((x)'.repeat(12000), false)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' ? v.reason : '').toMatch(/too deeply/)
    expect(performance.now() - start).toBeLessThan(BOUND_MS)
  })

  it.each([
    ['a quoted $(( nested eight thousand deep', `"${'$(('.repeat(8000)}${')'.repeat(8000)}"`],
    ['parentheses nested twenty thousand deep', `echo ${'('.repeat(20000)}${')'.repeat(20000)}`],
  ])('%s does not fail the guard, whatever the stack size; a refusal gives the nesting reason', (_name, command) => {
    const start = performance.now()
    const v = judge('b', 'safe', command, false)
    if (v.verdict === 'deny') expect(v.reason).toMatch(/too deeply/)
    expect(performance.now() - start).toBeLessThan(BOUND_MS)
  })

  it('a git push after parentheses nested twenty thousand deep is refused, whatever the stack size', () => {
    expect(judge('b', 'safe', `echo ${'('.repeat(20000)}${')'.repeat(20000)}; git push`, false).verdict).toBe('deny')
  })

  it('a 62 KB JSON argument', () => {
    const r = timed('b', 'safe', `aws dynamodb put-item --table-name T --item '${json(62000)}'`)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it.each([
    ['a comment of repeated method calls', `# ${repeat('x.run(', 62000)}`],
    ['a string of repeated method calls', `Write-Output '${repeat(')).run(', 62000)}'`],
    ['a launcher before a comment of repeated method calls', `$s = New-Object -ComObject WScript.Shell; # ${repeat('x.run(', 60000)}`],
  ])('PowerShell: %s', (_name, command) => {
    const r = timed('p', 'safe', command)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })
})
